/**
 * Ruling SEARCH-DEGRADED-1 (live audit 2026-12-07): the first meaning query after idle answered keyword-only and looked empty
 * ("ring for anniversary": 0 results, then 6 on the retry; 4 of ~135 requests, always the first uncached embeddable query). The
 * vector leg now asks ONCE more inside a bounded window: the retry joins the embed still in flight (no second charge, no second
 * provider call) or, when the charge itself was slow, charges again. Real timers, fake provider and budget DO, no database.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let incrDelays: number[] = [];
const client = {
  incr: vi.fn(async () => {
    const d = incrDelays.length ? incrDelays.shift()! : 0;
    await new Promise(r => setTimeout(r, d));
    return 1;
  }),
  expire: vi.fn(async () => 1),
  decr: vi.fn(async () => 0),
  set: vi.fn(async () => 'OK'),
};
vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: { getClient: () => client, isAvailable: () => true },
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({ sendAlert: vi.fn() }));
// the Postgres arm with an empty table: the leg ran to the end and found nothing
vi.mock('@ebda/database', async orig => ({
  ...(await orig<typeof import('@ebda/database')>()),
  prisma: { $queryRaw: vi.fn(async () => []) },
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeMoney: async () => null,
  storeDb: async () => ({}),
  storeRepo: async () => ({ backend: 'pg' }),
}));
vi.mock('../../apps/api/src/lib/savepoint', () => ({
  withSavepoint: async (f: () => unknown) => f(),
}));
vi.mock('../../apps/api/src/cf/bindings', () => ({ cfBindings: () => null }));

const { setEmbeddingProviderForTests, EMBED_MODEL, EMBED_DIMS } =
  await import('../../apps/api/src/lib/search/embedding-provider');
const {
  vectorLegForTests,
  clearQueryVectorCacheForTests,
  setLastQueryEmbedOkAtForTests,
  QUERY_EMBED_COLD_BUDGET_MS,
  VECTOR_LEG_DEADLINE_MS,
} = await import('../../apps/api/src/services/product-search.service');
const { clearQueryBudgetSpentForTests } =
  await import('../../apps/api/src/lib/search/embed-budget');

const STORE = '11111111-1111-4111-8111-111111111111';
const vec = () => new Array(EMBED_DIMS).fill(0.1);
let embedDelay = 0;
let embedSignals: Array<AbortSignal | undefined> = [];
const embed = vi.fn(async (t: string[], o?: { signal?: AbortSignal }) => {
  embedSignals.push(o?.signal);
  await new Promise<void>((res, rej) => {
    const timer = setTimeout(res, embedDelay);
    o?.signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      rej(new Error('aborted'));
    });
  });
  return t.map(vec);
});

describe('vector leg: one bounded retry on a transient miss', () => {
  beforeEach(() => {
    process.env.SEARCH_SEMANTIC_ENABLED = 'true';
    setEmbeddingProviderForTests({ model: EMBED_MODEL, embed });
    clearQueryVectorCacheForTests();
    clearQueryBudgetSpentForTests();
    embed.mockClear();
    client.incr.mockClear();
    embedSignals = [];
    incrDelays = [];
    embedDelay = 0;
    setLastQueryEmbedOkAtForTests(0); // a COLD isolate: the audited case
  });
  afterEach(() => {
    setEmbeddingProviderForTests(undefined);
    delete process.env.SEARCH_SEMANTIC_ENABLED;
  });

  it('a cold embed slower than the cold race is JOINED by the retry: answered, one provider call', async () => {
    embedDelay = QUERY_EMBED_COLD_BUDGET_MS + 400; // the model answers after the first race is lost
    const t0 = Date.now();
    const r = await vectorLegForTests(STORE, 'ring for anniversary', { searcher: 'ip:1.2.3.4' });
    expect(r.degraded).toBe(false); // before this change: true, and the page looked empty
    expect(embed).toHaveBeenCalledTimes(1); // joined, not paid twice
    expect(client.incr).toHaveBeenCalledTimes(4); // charged once (searcher + 3 daily counters)
    expect(Date.now() - t0).toBeLessThan(VECTOR_LEG_DEADLINE_MS);
  }, 10_000);

  it('a slow budget charge is charged again on the retry, now warm: answered', async () => {
    incrDelays = [1500, 1500, 1500, 1500]; // the first charge (4 parallel INCRs) loses its 800 ms step; the second is instant
    const t0 = Date.now();
    const r = await vectorLegForTests(STORE, 'ring for anniversary', { searcher: 'ip:1.2.3.4' });
    expect(r.degraded).toBe(false);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(Date.now() - t0).toBeLessThan(VECTOR_LEG_DEADLINE_MS);
  }, 10_000);

  it('still failing: degraded, bounded by the deadline, the provider never called twice', async () => {
    embedDelay = 60_000; // never answers
    const t0 = Date.now();
    const r = await vectorLegForTests(STORE, 'ring for anniversary', { searcher: 'ip:1.2.3.4' });
    const took = Date.now() - t0;
    expect(r).toMatchObject({ ids: [], degraded: true });
    expect(embed).toHaveBeenCalledTimes(1);
    expect(took).toBeLessThan(VECTOR_LEG_DEADLINE_MS + 500);
    // the leg gave up and aborted its own call
    await new Promise(r2 => setTimeout(r2, 20));
    expect(embedSignals[0]?.aborted).toBe(true);
  }, 10_000);

  it('two concurrent requests with the same cold query each run their OWN embed: nothing is shared across requests', async () => {
    // On Workers an I/O promise belongs to the request that started it: a second shopper must never wait on the first one's embed.
    embedDelay = QUERY_EMBED_COLD_BUDGET_MS + 400;
    const t0 = Date.now();
    const [a, b] = await Promise.all([
      vectorLegForTests(STORE, 'ring for anniversary', { searcher: 'ip:1.1.1.1' }),
      vectorLegForTests(STORE, 'ring for anniversary', { searcher: 'ip:2.2.2.2' }),
    ]);
    expect(a.degraded).toBe(false);
    expect(b.degraded).toBe(false);
    expect(embed).toHaveBeenCalledTimes(2); // one per request (a module-level map made it 1: the second awaited the first's I/O)
    expect(Date.now() - t0).toBeLessThan(VECTOR_LEG_DEADLINE_MS);
  }, 10_000);

  it('a refusal is final: no retry, no provider call (no searcher means no charge)', async () => {
    const t0 = Date.now();
    const r = await vectorLegForTests(STORE, 'ring for anniversary', {});
    expect(r).toMatchObject({ ids: [], degraded: true });
    expect(embed).not.toHaveBeenCalled();
    expect(Date.now() - t0).toBeLessThan(300);
  });

  it('a query that is not embedded is not degraded and not retried', async () => {
    const r = await vectorLegForTests(STORE, '5atem', { searcher: 'ip:1.2.3.4' });
    expect(r).toEqual({ ids: [], degraded: false, retryable: false });
    expect(embed).not.toHaveBeenCalled();
  });
});
