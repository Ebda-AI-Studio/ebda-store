import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { recordAiCall } from '../src/lib/ai/call-meter';
import { rollUpAiCallMeter } from '../src/services/ai-call-meter-rollup';
import { aiNeuronReport } from '../src/services/ai-neuron-report';

// COST-BOUNDED-1216 on workerd + the REAL platform D1 (Rule M11): the roll-up keeps the month's totals, is safe to run twice, deletes only old raw rows
// and one failing store never stops the rest. Plus the cached-input tokens and the hourly grouping of storefront query embeddings.
const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };
const DAY = 86_400_000;
const GLM = '@cf/zai-org/glm-5.3';
const NOW = new Date('2026-12-17T10:00:00Z');
const STORES = ['roll-a', 'roll-b', 'roll-bad'];

let seq = 0;
async function raw(o: {
  store: string | null;
  ageDays: number;
  model?: string;
  input?: number | null;
  output?: number | null;
  milli?: number | null;
  rate?: string | null;
  feature?: string;
}) {
  const at = NOW.getTime() - o.ageDays * DAY;
  await e.PLATFORM_DB.prepare(
    `INSERT INTO ai_call_meter (id, store_id, feature, model, outcome, input_tokens, output_tokens, neurons_milli, rate_version, calls, created_at)
     VALUES (?1, ?2, ?3, ?4, 'ok', ?5, ?6, ?7, ?8, 1, ?9)`
  )
    .bind(
      `r${seq++}`,
      o.store,
      o.feature ?? 'assistant',
      o.model ?? GLM,
      o.input === undefined ? 100 : o.input,
      o.output === undefined ? 10 : o.output,
      o.milli === undefined ? 1000 : o.milli,
      o.rate === undefined ? 'v1' : o.rate,
      at
    )
    .run();
}
const count = async (t: string): Promise<number> =>
  ((await e.PLATFORM_DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first()) as { n: number }).n;
const dailySnapshot = async () =>
  JSON.stringify(
    (
      (await e.PLATFORM_DB.prepare(
        'SELECT id, calls, unknown_calls, input_tokens, output_tokens, neurons_milli, rate_version FROM ai_call_meter_daily ORDER BY id'
      ).all()) as { results: unknown[] }
    ).results
  );
type RollupDb = NonNullable<Parameters<typeof rollUpAiCallMeter>[1]>;
const platform = () => e.PLATFORM_DB as unknown as RollupDb;

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  for (const s of STORES)
    await e.PLATFORM_DB.prepare(
      "INSERT OR IGNORE INTO stores (id, name, slug, owner_id, storage_backend) VALUES (?1, ?1, ?1, 'owner-1', 'do')"
    )
      .bind(s)
      .run();
});
beforeEach(async () => {
  await e.PLATFORM_DB.prepare('DELETE FROM ai_call_meter').run();
  await e.PLATFORM_DB.prepare('DELETE FROM ai_call_meter_daily').run();
});

describe('ai_call_meter roll-up', () => {
  it('the same month gives the same totals before and after the roll-up deletes raw rows', async () => {
    // the 5th to the 16th of December: all in the month of NOW, some older than the retention is not possible here, so also check the delete below
    for (const age of [1, 2, 3, 6, 9]) {
      await raw({ store: 'roll-a', ageDays: age, milli: 2500 });
      await raw({ store: 'roll-b', ageDays: age, milli: 700, model: '@cf/openai/gpt-oss-120b' });
    }
    await raw({ store: 'roll-a', ageDays: 2, input: null, output: null, milli: null });
    await raw({ store: null, ageDays: 0.1, milli: 300 });
    const before = await aiNeuronReport(NOW);
    const out = await rollUpAiCallMeter(NOW, platform());
    expect(out.failedStores).toBe(0);
    expect(out.rows).toBeGreaterThan(0);
    const after = await aiNeuronReport(NOW);
    expect(after.stores).toEqual(before.stores);
    expect(after.totalNeurons).toBe(before.totalNeurons);
    expect(after.platformNeurons).toBe(before.platformNeurons);
    expect(after.unknownCalls).toBe(before.unknownCalls);
    expect(before.unknownCalls).toBe(1);
    // and after the raw rows of the finished days are gone (35+ days later) the figure for those days still stands from the daily rows
    const later = new Date(NOW.getTime() + 40 * DAY);
    await rollUpAiCallMeter(later, platform());
    expect(await count('ai_call_meter')).toBe(0);
    const decMonthEnd = new Date('2026-12-31T20:00:00Z');
    const kept = await aiNeuronReport(decMonthEnd);
    expect(kept.stores.map(s => s.storeId).sort()).toEqual(['roll-a', 'roll-b']);
    expect(kept.stores.find(s => s.storeId === 'roll-a')!.neurons).toBe(
      before.stores.find(s => s.storeId === 'roll-a')!.neurons
    );
  });

  it('running it twice changes nothing', async () => {
    for (const age of [1, 2, 5]) await raw({ store: 'roll-a', ageDays: age });
    await raw({ store: 'roll-a', ageDays: 50 });
    await rollUpAiCallMeter(NOW, platform());
    const first = await dailySnapshot();
    const rawLeft = await count('ai_call_meter');
    const again = await rollUpAiCallMeter(NOW, platform());
    expect(await dailySnapshot()).toBe(first);
    expect(await count('ai_call_meter')).toBe(rawLeft);
    expect(again.deleted).toBe(0);
  });

  it('deletes raw rows older than 35 days only, keeps younger ones, and rolls the old day up first', async () => {
    await raw({ store: 'roll-a', ageDays: 40, milli: 4000 });
    await raw({ store: 'roll-a', ageDays: 20, milli: 1000 });
    const out = await rollUpAiCallMeter(NOW, platform());
    expect(out.deleted).toBe(1);
    expect(await count('ai_call_meter')).toBe(1);
    const old = (await e.PLATFORM_DB.prepare(
      'SELECT SUM(neurons_milli) AS n FROM ai_call_meter_daily WHERE store_id = ?1'
    )
      .bind('roll-a')
      .first()) as { n: number };
    expect(old.n).toBe(5000);
  });

  it('keeps the rate version per rolled-up row and counts unknown tokens apart', async () => {
    await raw({ store: 'roll-a', ageDays: 1, rate: 'v1', milli: 1000 });
    await raw({ store: 'roll-a', ageDays: 1, rate: 'v2', milli: 2000 });
    await raw({ store: 'roll-a', ageDays: 1, rate: null, input: null, output: null, milli: null });
    await rollUpAiCallMeter(NOW, platform());
    const rows = (
      (await e.PLATFORM_DB.prepare(
        'SELECT rate_version AS rv, calls, unknown_calls AS u, neurons_milli AS n FROM ai_call_meter_daily ORDER BY rate_version'
      ).all()) as { results: Array<{ rv: string; calls: number; u: number; n: number }> }
    ).results;
    expect(rows).toEqual([
      { rv: 'none', calls: 1, u: 1, n: 0 },
      { rv: 'v1', calls: 1, u: 0, n: 1000 },
      { rv: 'v2', calls: 1, u: 0, n: 2000 },
    ]);
  });

  it('one failing store never stops the rest, and nothing is deleted until every store rolled up', async () => {
    await raw({ store: 'roll-a', ageDays: 1 });
    await raw({ store: 'roll-bad', ageDays: 1 });
    await raw({ store: 'roll-b', ageDays: 1 });
    await raw({ store: 'roll-a', ageDays: 40 });
    const wrapped: RollupDb = {
      prepare: (sql: string) => {
        const st = platform().prepare(sql);
        return {
          ...st,
          bind: (...v: unknown[]) => Object.assign(st.bind(...v), { __store: v[1] }),
        } as never;
      },
      batch: async stmts => {
        if (stmts.some(s => (s as unknown as { __store?: unknown }).__store === 'roll-bad'))
          throw new Error('boom');
        return platform().batch(stmts);
      },
    };
    const out = await rollUpAiCallMeter(NOW, wrapped);
    expect(out.failedStores).toBe(1);
    const stores = (
      (await e.PLATFORM_DB.prepare(
        'SELECT DISTINCT store_id AS s FROM ai_call_meter_daily ORDER BY 1'
      ).all()) as {
        results: Array<{ s: string }>;
      }
    ).results.map(r => r.s);
    expect(stores).toEqual(['roll-a', 'roll-b']);
    expect(out.deleted).toBe(0);
    expect(await count('ai_call_meter')).toBe(4);
    // the next run, without the fault, finishes the job
    const next = await rollUpAiCallMeter(NOW, platform());
    expect(next.failedStores).toBe(0);
    expect(next.deleted).toBe(1);
  });

  it('deletes in batches', async () => {
    for (let i = 0; i < 7; i++) await raw({ store: 'roll-a', ageDays: 41 });
    const out = await rollUpAiCallMeter(NOW, platform());
    expect(out.deleted).toBe(7);
    expect(await count('ai_call_meter')).toBe(0);
  });
});

type Recorded = {
  input_tokens: number | null;
  cached_input_tokens: number | null;
  neurons_milli: number | null;
  rate_note: string | null;
};
async function recorded(feature: string, reply: unknown): Promise<Recorded> {
  recordAiCall({ storeId: 'roll-a', feature, model: GLM, outcome: 'ok', reply });
  for (let i = 0; i < 100; i++) {
    const r = (await e.PLATFORM_DB.prepare('SELECT * FROM ai_call_meter WHERE feature = ?1')
      .bind(feature)
      .first()) as Recorded | null;
    if (r) return r;
    await new Promise(res => setTimeout(res, 20));
  }
  throw new Error('row did not land');
}

describe('cached input tokens', () => {
  it('stores the cached count the reply gives, and null (never 0) when it gives none', async () => {
    const withCache = await recorded('wl-cache', {
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 5,
        prompt_tokens_details: { cached_tokens: 800 },
      },
    });
    expect(withCache.cached_input_tokens).toBe(800);
    const without = await recorded('wl-nocache', {
      usage: { prompt_tokens: 10, completion_tokens: 1 },
    });
    expect(without.cached_input_tokens).toBeNull();
  });

  it('a reply with cached tokens is calculated at the normal rate and marked, so the figure is never too low', async () => {
    const usage = { prompt_tokens: 1000, completion_tokens: 100 };
    const plain = await recorded('wl-plain', { usage });
    const cached = await recorded('wl-cached', {
      usage: { ...usage, prompt_tokens_details: { cached_tokens: 900 } },
    });
    expect(cached.neurons_milli).toBe(plain.neurons_milli);
    expect(cached.rate_note).toBe('cached-at-normal-rate');
    expect(plain.rate_note).toBeNull();
  });

  it('carries the cached tokens and the upper-bound mark through the roll-up', async () => {
    await e.PLATFORM_DB.prepare(
      `INSERT INTO ai_call_meter (id, store_id, feature, model, outcome, input_tokens, output_tokens, cached_input_tokens, neurons_milli, rate_version, rate_note, calls, created_at)
       VALUES ('c1', 'roll-a', 'assistant', ?1, 'ok', 1000, 10, 900, 5000, 'v1', 'cached-at-normal-rate', 1, ?2)`
    )
      .bind(GLM, NOW.getTime() - DAY)
      .run();
    await rollUpAiCallMeter(NOW, platform());
    const r = (await e.PLATFORM_DB.prepare(
      'SELECT cached_input_tokens AS c, upper_bound_calls AS u FROM ai_call_meter_daily'
    ).first()) as { c: number; u: number };
    expect(r).toEqual({ c: 900, u: 1 });
  });
});

describe('storefront query embeddings', () => {
  it('share one row per store and hour, with the call count', async () => {
    for (let i = 0; i < 3; i++)
      recordAiCall({
        storeId: 'roll-a',
        feature: 'search-query',
        model: '@cf/baai/bge-m3',
        outcome: 'ok',
        reply: { shape: [1, 1024] },
      });
    let n = 0;
    for (let i = 0; i < 100 && n < 3; i++) {
      await new Promise(res => setTimeout(res, 20));
      n = (
        (await e.PLATFORM_DB.prepare(
          "SELECT COALESCE(SUM(calls), 0) AS n FROM ai_call_meter WHERE feature = 'search-query'"
        ).first()) as { n: number }
      ).n;
    }
    expect(n).toBe(3);
    expect(
      await e.PLATFORM_DB.prepare(
        "SELECT COUNT(*) AS n FROM ai_call_meter WHERE feature = 'search-query'"
      ).first()
    ).toEqual({ n: 1 });
  });
});
