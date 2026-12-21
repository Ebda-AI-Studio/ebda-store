/**
 * Gold-rate pricing, Task 11 (Ruling B5-15): the 6-hourly feed cron's handler. An idle tick opens no
 * step; both feeds down writes nothing and raises ONE P1; disagreeing feeds store every opted-in
 * store's rate PENDING (never applied) and alert the operator; an ok quote is applied per store
 * through the service as the `feed` actor with the store's own premium.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  stores: [] as Array<{ storeId: string; premiumBps: number; demo?: boolean }>,
  applied: [] as Array<{
    storeId: string;
    rates: Array<{ karat: number; ratePerGram: number }>;
    actor: Record<string, unknown>;
  }>,
  pendingFor: new Set<string>(),
  alerts: [] as Array<{ level: string; source?: string; title: string }>,
  emails: [] as Array<{ kind: string; to: string }>,
  failApplyFor: new Set<string>(),
  failEmail: 0,
  sentinels: new Set<string>(),
  /** Stamps with a value (the last good feed run); plain sentinels stay in `sentinels`. */
  kv: new Map<string, string>(),
}));
vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: {
    getClient: () => ({
      get: async (k: string) => h.kv.get(k) ?? (h.sentinels.has(k) ? '1' : null),
      set: async (k: string, v?: string) => {
        if (typeof v === 'string' && v !== '1') h.kv.set(k, v);
        else h.sentinels.add(k);
        return 'OK';
      },
      del: async (k: string) => {
        h.sentinels.delete(k);
        h.kv.delete(k);
        return 1;
      },
    }),
  },
}));
vi.mock('../../apps/api/src/lib/definer', () => ({
  goldFeedStores: async () => h.stores,
  goldRateWatch: async () => [],
}));
vi.mock('../../apps/api/src/services/gold-rate/gold-rate.service', () => ({
  GoldRateService: {
    applyRates: async (
      storeId: string,
      input: { rates: Array<{ karat: number; ratePerGram: number }> },
      actor: Record<string, unknown>
    ) => {
      h.applied.push({ storeId, rates: input.rates, actor });
      if (h.failApplyFor.has(storeId)) {
        const e = new Error('catalogue too large') as Error & { code: string };
        e.code = 'GOLD_CATALOGUE_TOO_LARGE';
        throw e;
      }
      const pending = h.pendingFor.has(storeId) || actor.forcePending === true;
      return pending
        ? {
            applied: [],
            pending: [
              { id: 'p1', karat: 21, ratePerGram: input.rates[1].ratePerGram, jumpBps: 700 },
            ],
            repriced: 0,
          }
        : {
            applied: input.rates.map(r => ({ id: 'x', karat: r.karat })),
            pending: [],
            repriced: 3,
          };
    },
  },
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({
  sendAlert: async (o: { level: string; source?: string; title: string }) => {
    h.alerts.push(o);
    return {};
  },
}));
vi.mock('../../apps/api/src/services/email.service', () => ({
  EmailService: {
    sendGoldRateNotice: async (_s: string, kind: string, d: { to: string }) => {
      if (h.failEmail > 0) {
        h.failEmail--;
        throw new Error('smtp down');
      }
      h.emails.push({ kind, to: d.to });
    },
  },
}));
vi.mock('../../apps/api/src/lib/jobs/store-db', async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    withStoreDb: async (_id: string, fn: (db: unknown) => unknown) =>
      fn({
        store: { findUnique: async () => ({ name: 'Dahab', owner: { email: 'o@example.com' } }) },
      }),
  };
});
vi.mock('@ebda/database', async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    runInStoreScope: async (_id: string, fn: () => unknown) => fn(),
    withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
      fn({
        store: { findUnique: async () => ({ name: 'Dahab', owner: { email: 'o@example.com' } }) },
      }),
  };
});

const { handleGoldRateFeedFetch } =
  await import('../../apps/api/src/lib/inngest/functions/gold-rate-feed-fetch');
import {
  goldFeed,
  type GoldFeedQuote,
  type GoldFeedResult,
} from '../../apps/api/src/services/gold-rate/feed/adapter';
import { FALLBACK_URLS } from '../../apps/api/src/services/gold-rate/feed/currency-api';
import { resetUsdEgpMemo, USD_RATES_URL } from '../../apps/api/src/services/gold-rate/feed/er-api';
import { GOLD_SPOT_URL } from '../../apps/api/src/services/gold-rate/feed/gold-api';

let steps = 0;
const step = {
  run: async <T>(_id: string, fn: () => Promise<T>) => {
    steps++;
    return fn();
  },
};
const quote = (per24: number, source: 'primary' | 'fallback' = 'primary'): GoldFeedQuote => ({
  per24kGramPiastres: per24,
  fetchedAt: '2026-10-22T09:00:00.000Z',
  source,
  exact: { num: String(per24), den: '1' },
  reference: {
    xauUsdMicro: 4082300049,
    usdEgpMicro: 54385184,
    quotedAt: '2026-10-22T09:00:00.000Z',
  },
});
const adapter = (r: GoldFeedResult) => ({ fetch: async () => r });

beforeEach(() => {
  h.stores = [];
  h.applied.length = 0;
  h.pendingFor.clear();
  h.alerts.length = 0;
  h.emails.length = 0;
  h.failApplyFor.clear();
  h.failEmail = 0;
  h.sentinels.clear();
  h.kv.clear();
  steps = 0;
});

describe('gold-rate feed cron', () => {
  it('no store opted in: returns before opening any step (an empty tick costs one execution)', async () => {
    expect(await handleGoldRateFeedFetch({ step }, adapter({ kind: 'down' }))).toEqual({
      stores: 0,
    });
    expect(steps).toBe(0);
    expect(h.alerts).toEqual([]);
  });

  it('both feeds down: NO write, ONE P1, the last stored rate keeps serving', async () => {
    h.stores = [
      { storeId: 'a', premiumBps: 0 },
      { storeId: 'b', premiumBps: 0 },
    ];
    const r = await handleGoldRateFeedFetch({ step }, adapter({ kind: 'down' }));
    expect(r.outcome).toBe('down');
    expect(h.applied).toEqual([]);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ level: 'p1', source: 'cron.gold-rate-feed' });
  });

  describe('paging rule: a P1 only when the last good rate is more than 12 h old', () => {
    const HOUR = 3_600_000;
    const downRun = () => {
      h.stores = [{ storeId: 'a', premiumBps: 0 }];
      return handleGoldRateFeedFetch({ step }, adapter({ kind: 'down' }));
    };
    it('last good run 6 h ago (one missed 6-hourly tick): an INFO, nobody is paged', async () => {
      h.kv.set('gold:feed:last-ok', String(Date.now() - 6 * HOUR));
      await downRun();
      expect(h.alerts).toHaveLength(1);
      expect(h.alerts[0]).toMatchObject({ level: 'info', source: 'cron.gold-rate-feed' });
    });
    it('last good run 13 h ago: the P1 pages', async () => {
      h.kv.set('gold:feed:last-ok', String(Date.now() - 13 * HOUR));
      await downRun();
      expect(h.alerts[0]).toMatchObject({ level: 'p1', source: 'cron.gold-rate-feed' });
    });
    it('no record of a good run (expired or never): fail loud with the P1', async () => {
      await downRun();
      expect(h.alerts[0]).toMatchObject({ level: 'p1' });
    });
    it('an ok run records the time, so the next outage is judged from it', async () => {
      h.stores = [{ storeId: 'a', premiumBps: 0 }];
      await handleGoldRateFeedFetch({ step }, adapter({ kind: 'ok', quote: quote(713_800) }));
      expect(Math.abs(Number(h.kv.get('gold:feed:last-ok')) - Date.now())).toBeLessThan(60_000);
      await downRun();
      expect(h.alerts[0]).toMatchObject({ level: 'info' });
    });
  });

  it('reports each failed source without leaking provider URLs, bodies or thrown messages', async () => {
    h.stores = [{ storeId: 'a', premiumBps: 0 }];
    resetUsdEgpMemo();
    const adapter = goldFeed({
      fetchImpl: async (url, init) => {
        if (url === GOLD_SPOT_URL) return new Response(null, { status: 503 });
        if (url === USD_RATES_URL) return Response.json({ detail: 'private-provider-payload' });
        if (url === FALLBACK_URLS[0]) throw new Error('https://example.test/?token=fake-secret');
        if (url === FALLBACK_URLS[1]) {
          expect(init?.signal).toBeInstanceOf(AbortSignal);
          throw new DOMException('Request timed out', 'TimeoutError');
        }
        throw new Error('Unexpected feed endpoint');
      },
    });

    expect(await handleGoldRateFeedFetch({ step }, adapter)).toEqual({
      stores: 1,
      outcome: 'down',
    });
    expect(h.applied).toEqual([]);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({
      level: 'p1',
      context: {
        stores: 1,
        failures: {
          spot: { code: 'http', status: 503 },
          fx: { code: 'schema' },
          'currency-cdn': { code: 'network' },
          'currency-mirror': { code: 'timeout' },
        },
      },
    });
    expect(JSON.stringify(h.alerts)).not.toMatch(/https?:|fake-secret|private-provider-payload/);
  });

  it("an ok quote is applied to each store as the feed actor, with that store's own premium", async () => {
    h.stores = [
      { storeId: 'a', premiumBps: 0 },
      { storeId: 'b', premiumBps: 250 },
    ];
    const r = await handleGoldRateFeedFetch(
      { step },
      adapter({ kind: 'ok', quote: quote(713_800) })
    );
    expect(r).toMatchObject({ stores: 2, applied: 6, pending: 0, outcome: 'ok' });
    const a = h.applied.find(x => x.storeId === 'a')!;
    const b = h.applied.find(x => x.storeId === 'b')!;
    expect(a.rates.map(x => [x.karat, x.ratePerGram])).toEqual([
      [24, 713_800],
      [21, 624_575],
      [18, 535_350],
    ]);
    expect(b.rates[0].ratePerGram).toBe(731_645); // +250 bps, once
    expect(a.actor).toMatchObject({
      feed: expect.objectContaining({ source: 'primary' }),
      forcePending: false,
    });
    expect(h.alerts).toEqual([]);
  });

  it('a demo store is applied past the jump gate; a real store is not', async () => {
    h.stores = [
      { storeId: 'demo', premiumBps: 0, demo: true },
      { storeId: 'real', premiumBps: 0 },
    ];
    await handleGoldRateFeedFetch({ step }, adapter({ kind: 'ok', quote: quote(713_800) }));
    expect(h.applied.find(x => x.storeId === 'demo')!.actor).toMatchObject({ skipJumpGate: true });
    expect(h.applied.find(x => x.storeId === 'real')!.actor).not.toHaveProperty('skipJumpGate');
  });

  const disagreeing = (diffBps = 241) =>
    adapter({
      kind: 'disagree',
      primary: quote(713_800),
      fallback: quote(731_000, 'fallback'),
      diffBps,
    });

  it('feeds DISAGREE: a demo store (no owner to decide) takes the primary rate, only a real store goes pending', async () => {
    h.stores = [
      { storeId: 'demo', premiumBps: 0, demo: true },
      { storeId: 'real', premiumBps: 0 },
    ];
    await handleGoldRateFeedFetch({ step }, disagreeing());
    expect(h.applied.find(x => x.storeId === 'demo')!.actor).toMatchObject({ forcePending: false });
    expect(h.applied.find(x => x.storeId === 'real')!.actor).toMatchObject({ forcePending: true });
  });

  it('feeds DISAGREE (GOLD-DISAGREE-MERCHANT-1): every store gets a PENDING rate carrying both values, ONE owner email each, an INFO (not a P1) for the operator', async () => {
    h.stores = [
      { storeId: 'a', premiumBps: 0 },
      { storeId: 'b', premiumBps: 250 },
    ];
    const r = await handleGoldRateFeedFetch({ step }, disagreeing());
    expect(r).toMatchObject({ outcome: 'disagree', applied: 0, pending: 2 });
    expect(h.applied.every(x => x.actor.forcePending === true)).toBe(true);
    expect(h.alerts.map(a => [a.level, a.source])).toEqual([
      ['info', 'cron.gold-rate-feed-disagree'],
    ]);
    expect(h.alerts.some(a => a.level === 'p1' || a.level === 'p0')).toBe(false);
    expect(h.emails).toEqual([
      { kind: 'disagree', to: 'o@example.com' },
      { kind: 'disagree', to: 'o@example.com' },
    ]);
    // the reference carries both feed values and THAT store's fallback candidates (premium applied)
    const feedB = (h.applied.find(x => x.storeId === 'b')!.actor as { feed: { disagree: any } })
      .feed.disagree;
    expect(feedB).toMatchObject({ diffBps: 241, primary24k: 713_800, fallback24k: 731_000 });
    expect(feedB.fallbackRates[24]).toBe(749_275); // 731 000 + 250 bps
  });

  it('a disagreement that lasts several ticks notifies ONCE per store; when the feeds agree the episode ends and a NEW disagreement notifies again', async () => {
    h.stores = [{ storeId: 'a', premiumBps: 0 }];
    await handleGoldRateFeedFetch({ step }, disagreeing());
    await handleGoldRateFeedFetch({ step }, disagreeing(300));
    await handleGoldRateFeedFetch({ step }, disagreeing(280));
    expect(h.emails).toHaveLength(1);
    await handleGoldRateFeedFetch({ step }, adapter({ kind: 'ok', quote: quote(713_800) }));
    expect(h.sentinels.has('gold:disagree-mail:a')).toBe(false);
    await handleGoldRateFeedFetch({ step }, disagreeing());
    expect(h.emails).toHaveLength(2);
  });

  it('feeds WILDLY apart (over the sanity bound): a platform P1, nothing stored, no merchant asked', async () => {
    h.stores = [
      { storeId: 'a', premiumBps: 0 },
      { storeId: 'b', premiumBps: 0 },
    ];
    const r = await handleGoldRateFeedFetch({ step }, disagreeing(2500));
    expect(r).toMatchObject({ outcome: 'broken' });
    expect(h.applied).toEqual([]);
    expect(h.emails).toEqual([]);
    expect(h.alerts.map(a => [a.level, a.source])).toEqual([['p1', 'cron.gold-rate-feed-broken']]);
  });

  it("a rate over a store's jump gate is stored pending and its owner is emailed, the other store applies", async () => {
    h.stores = [
      { storeId: 'a', premiumBps: 0 },
      { storeId: 'b', premiumBps: 0 },
    ];
    h.pendingFor.add('a');
    const r = await handleGoldRateFeedFetch(
      { step },
      adapter({ kind: 'ok', quote: quote(713_800) })
    );
    expect(r).toMatchObject({ applied: 3, pending: 1 });
    expect(h.emails).toEqual([{ kind: 'pending', to: 'o@example.com' }]);
  });

  // Ruling B5-36
  it("one store's apply error is a P1 for that store and the stores after it still get the rate", async () => {
    h.stores = [
      { storeId: 'a', premiumBps: 0 },
      { storeId: 'b', premiumBps: 0 },
      { storeId: 'c', premiumBps: 0 },
    ];
    h.failApplyFor.add('a');
    const r = await handleGoldRateFeedFetch(
      { step },
      adapter({ kind: 'ok', quote: quote(713_800) })
    );
    expect(r).toMatchObject({ applied: 6, failed: 1 });
    expect(h.applied.map(x => x.storeId)).toEqual(['a', 'b', 'c']);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ level: 'p1', source: 'cron.gold-rate-feed-store-failed' });
  });

  it('an email error after applyRates committed does not re-run applyRates, and is a P1', async () => {
    h.stores = [{ storeId: 'a', premiumBps: 0 }];
    h.pendingFor.add('a');
    h.failEmail = 1;
    const r = await handleGoldRateFeedFetch(
      { step },
      adapter({ kind: 'ok', quote: quote(713_800) })
    );
    expect(h.applied).toHaveLength(1); // applied exactly once
    expect(r).toMatchObject({ pending: 1, failed: 0 });
    expect(h.emails).toEqual([]);
    expect(h.alerts.map(a => a.source)).toEqual(['cron.gold-rate-feed-notice-failed']);
  });

  it('the pending email goes once per rate: a repeat for the same rate id is not sent again', async () => {
    h.stores = [{ storeId: 'a', premiumBps: 0 }];
    h.pendingFor.add('a');
    const q = adapter({ kind: 'ok', quote: quote(713_800) });
    await handleGoldRateFeedFetch({ step }, q);
    await handleGoldRateFeedFetch({ step }, q); // the mock returns the same pending rate id 'p1'
    expect(h.emails).toHaveLength(1);
  });
});
