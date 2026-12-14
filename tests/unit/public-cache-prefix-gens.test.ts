/**
 * GET /public/products p95 alert (2026-12-07): an uncached read made 6 AuthState calls. The cache fill read the store's
 * generations in front of the data read although the edge fill snapshot had just read the same prefix names for the same
 * request. `getCached(..., { prefixGens })` reuses them: one round trip fewer in front of the response, while the fill-race
 * guard (FIX-001: a write that lands during a fill must not be republished) is unchanged.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  shared: new Map<string, string>(),
  gens: new Map<string, number>(),
  reads: [] as string[][],
}));

vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: {
    isAvailable: () => true,
    get: vi.fn(async (key: string) => h.shared.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      h.shared.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      h.shared.delete(key);
    }),
    deleteByPattern: vi.fn(async () => 0),
    getCacheGenerations: vi.fn(async (names: string[]) => {
      h.reads.push(names);
      return names.map(n => (h.gens.has(n) ? String(h.gens.get(n)) : null));
    }),
    bumpCacheGeneration: vi.fn(async (name: string) => {
      h.gens.set(name, (h.gens.get(name) ?? 0) + 1);
    }),
  },
}));
vi.mock('../../apps/api/src/lib/db-retry', () => ({
  retryTransientRead: (fn: () => Promise<unknown>) => fn(),
}));
vi.mock('../../apps/api/src/lib/revalidate-storefront', () => ({ revalidateStorefront: vi.fn() }));

const STORE = '2c2bad45-4479-46a5-ad3a-6c5df517fe8e';
const KEY = `public:products:${STORE}:{"limit":17}`;
const PREFIXES = ['', 'public:', 'public:products:', `public:products:${STORE}:`];
const snapshot = (over: Record<string, string> = {}) =>
  new Map<string, string>([
    ...PREFIXES.map(n => [n, '0'] as [string, string]),
    ...Object.entries(over),
  ]);

beforeEach(() => {
  h.shared.clear();
  h.gens.clear();
  h.reads.length = 0;
  vi.resetModules();
});

describe('getCached prefixGens', () => {
  it('without it a fill reads the generations three times (before, check, re-check)', async () => {
    const { getCached } = await import('../../apps/api/src/lib/public-cache');
    await getCached(KEY, 120, async () => ({ ok: 1 }));
    expect(h.reads).toHaveLength(3);
  });

  it('with the snapshot values the fill makes NO read in front of the data read, and still caches', async () => {
    const { getCached } = await import('../../apps/api/src/lib/public-cache');
    let readsWhenFetching = -1;
    await getCached(
      KEY,
      120,
      async () => {
        readsWhenFetching = h.reads.length;
        return { ok: 1 };
      },
      { prefixGens: snapshot() }
    );
    expect(readsWhenFetching).toBe(0);
    expect(h.reads).toHaveLength(2); // only the post-fetch check and re-check
    expect(h.reads.every(r => !r.includes(KEY))).toBe(true);
    expect(h.shared.get(KEY)).toBe(JSON.stringify({ ok: 1 }));
  });

  it('a write that lands DURING the fill still stops it caching (FIX-001 unchanged)', async () => {
    const cache = await import('../../apps/api/src/lib/public-cache');
    const out = await cache.getCached(
      KEY,
      120,
      async () => {
        await cache.invalidateCachedPrefix(`public:products:${STORE}:`);
        return { price: 'old' };
      },
      { prefixGens: snapshot() }
    );
    expect(out).toEqual({ price: 'old' });
    expect(h.shared.has(KEY)).toBe(false);
  });

  it('a write between the snapshot and the fill also stops it (an earlier read is only more conservative)', async () => {
    const cache = await import('../../apps/api/src/lib/public-cache');
    await cache.invalidateCachedPrefix(`public:products:${STORE}:`); // bump after the snapshot was read
    await cache.getCached(KEY, 120, async () => ({ price: 'maybe-old' }), {
      prefixGens: snapshot(),
    });
    expect(h.shared.has(KEY)).toBe(false);
  });

  it('a snapshot missing a prefix name falls back to the full read', async () => {
    const { getCached } = await import('../../apps/api/src/lib/public-cache');
    const partial = snapshot();
    partial.delete(`public:products:${STORE}:`);
    await getCached(KEY, 120, async () => ({ ok: 1 }), { prefixGens: partial });
    expect(h.reads).toHaveLength(3);
    expect(h.reads[0]).toContain(KEY);
  });
});
