import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { meteredAiRun, recordAiCall } from '../src/lib/ai/call-meter';
import { NEURON_RATES, RATE_VERSION } from '../src/lib/ai/neuron-rates';

// COST-MEASURE-1217 on workerd + the REAL platform D1 (Rule M11): the migration creates the table with NULLABLE token columns, and the recorder writes
// one row per call through the real router. An unknown token count lands as NULL, never 0.
const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };
const STORE = 'meter-store-1';

type Row = {
  feature: string;
  model: string;
  outcome: string;
  input_tokens: number | null;
  output_tokens: number | null;
  neurons_milli: number | null;
  rate_version: string | null;
  store_id: string | null;
};
const rows = async (feature: string): Promise<Row[]> =>
  (
    (await e.PLATFORM_DB.prepare('SELECT * FROM ai_call_meter WHERE feature = ?1')
      .bind(feature)
      .all()) as { results: Row[] }
  ).results;
/** the write is detached (waitUntil): wait for it to land */
async function waitRows(feature: string, n: number): Promise<Row[]> {
  for (let i = 0; i < 100; i++) {
    const r = await rows(feature);
    if (r.length >= n) return r;
    await new Promise(res => setTimeout(res, 20));
  }
  return rows(feature);
}

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  await e.PLATFORM_DB.prepare(
    "INSERT OR IGNORE INTO stores (id, name, slug, owner_id, storage_backend) VALUES (?1, ?1, ?1, 'owner-1', 'do')"
  )
    .bind(STORE)
    .run();
});

describe('ai_call_meter on D1', () => {
  it('the table has nullable token and neuron columns', async () => {
    const cols = (
      (await e.PLATFORM_DB.prepare('PRAGMA table_info(ai_call_meter)').all()) as {
        results: Array<{ name: string; notnull: number }>;
      }
    ).results;
    const nullable = (n: string) => cols.find(c => c.name === n)?.notnull === 0;
    for (const c of ['input_tokens', 'output_tokens', 'neurons_milli', 'rate_version', 'store_id'])
      expect(nullable(c), c).toBe(true);
  });

  it('an ok call stores its tokens, the neurons as calculated and the rate version', async () => {
    recordAiCall({
      storeId: STORE,
      feature: 'wl-ok',
      model: '@cf/zai-org/glm-5.3',
      outcome: 'ok',
      reply: { usage: { prompt_tokens: 1000, completion_tokens: 200 } },
    });
    const [r] = await waitRows('wl-ok', 1);
    expect(r).toMatchObject({ input_tokens: 1000, output_tokens: 200, rate_version: RATE_VERSION });
    // 1000 x 127273/1e6 + 200 x 400000/1e6 = 127.273 + 80 neurons
    expect(r!.neurons_milli).toBe(Math.round((1000 * 127273 + 200 * 400000) / 1000));
  });

  it('a model that returns no token count stores NULL tokens and NULL neurons, never 0', async () => {
    const ai = { run: async () => ({ shape: [1, 1024], data: [[0.1]] }) };
    await meteredAiRun(ai, { storeId: null, feature: 'wl-embed' }, '@cf/baai/bge-m3', {
      text: ['a'],
    });
    const [r] = await waitRows('wl-embed', 1);
    expect(r).toMatchObject({
      store_id: null,
      input_tokens: null,
      output_tokens: null,
      neurons_milli: null,
    });
  });

  it('a call that threw is recorded as failed with unknown tokens; the error still reaches the caller', async () => {
    const ai = {
      run: async () => {
        throw new Error('capacity');
      },
    };
    await expect(
      meteredAiRun(ai, { storeId: STORE, feature: 'wl-fail' }, '@cf/baai/bge-m3', {})
    ).rejects.toThrow('capacity');
    const [r] = await waitRows('wl-fail', 1);
    expect(r).toMatchObject({ outcome: 'failed', input_tokens: null, neurons_milli: null });
  });

  it('a refused call (no model call was made) is a known zero', async () => {
    recordAiCall({
      storeId: STORE,
      feature: 'wl-refused',
      model: '@cf/zai-org/glm-5.3',
      outcome: 'refused',
    });
    const [r] = await waitRows('wl-refused', 1);
    expect(r).toMatchObject({
      outcome: 'refused',
      input_tokens: 0,
      output_tokens: 0,
      neurons_milli: 0,
    });
  });

  it('a write that fails (unknown store) never throws into the caller', async () => {
    expect(() =>
      recordAiCall({
        storeId: 'no-such-store',
        feature: 'wl-bad',
        model: '@cf/zai-org/glm-5.3',
        outcome: 'ok',
        reply: { usage: { prompt_tokens: 1, completion_tokens: 1 } },
      })
    ).not.toThrow();
    await new Promise(res => setTimeout(res, 100));
    expect(await rows('wl-bad')).toHaveLength(0);
  });

  it('the report reads this month from D1: neurons summed, unknown-token calls counted apart, platform calls apart', async () => {
    const { aiNeuronReport } = await import('../src/services/ai-neuron-report');
    const ins = (
      id: string,
      store: string | null,
      model: string,
      milli: number | null,
      at: number
    ) =>
      e.PLATFORM_DB.prepare(
        `INSERT INTO ai_call_meter (id, store_id, feature, model, outcome, input_tokens, output_tokens, neurons_milli, rate_version, created_at)
         VALUES (?1, ?2, 'wl-report', ?3, 'ok', 1, 1, ?4, 'v', ?5)`
      )
        .bind(id, store, model, milli, at)
        .run();
    const now = Date.now();
    await ins('rep-1', STORE, '@cf/zai-org/glm-5.3', 2000, now - 1000);
    await ins('rep-2', STORE, '@cf/zai-org/glm-5.3', 3000, now - 2000);
    await ins('rep-3', STORE, '@cf/baai/bge-m3', null, now - 3000);
    await ins('rep-4', null, '@cf/baai/bge-m3', 500, now - 4000);
    await ins('rep-old', STORE, '@cf/zai-org/glm-5.3', 999000, now - 90 * 86_400_000); // a previous month: not counted
    const r = await aiNeuronReport(new Date(now));
    const s = r.stores.find(x => x.storeId === STORE)!;
    expect(s.unknownCalls).toBe(2); // rep-3 and the failed call of the test above
    expect(s.neurons).toBeGreaterThanOrEqual(5); // the rows above (other tests' rows of this store may add to it)
    expect(s.neurons).toBeLessThan(900); // the 90-day-old row is excluded
    expect(r.platformNeurons).toBeGreaterThanOrEqual(0.5);
  });

  it('every model in the rate table has a rate version to store', () => {
    for (const m of Object.keys(NEURON_RATES)) expect(NEURON_RATES[m]!.inPerM).toBeGreaterThan(0);
  });
});
