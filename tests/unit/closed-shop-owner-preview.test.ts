/**
 * CLOSED-SHOP-OWNER-PREVIEW-1: the narrow rules of the owner preview in the ONE public store resolver
 * (`resolvePublicStoreId`, apps/api/src/utils/store-helpers.ts) and in the one cache-header helper (`setEdgeCache`).
 *
 * The end-to-end proof (built Worker + D1, real mint route) is apps/api/workers-test/closed-shop-owner-preview.test.ts.
 * Here: the cases that need a controlled Redis (an expired token, a token without its user) and the cache headers.
 *
 * Mutation-proof: drop the method check, the path allow-list, the `userId` check, the "both selectors name the same
 * store" check or the `private, no-store` branch in setEdgeCache -> a test below reddens.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response } from 'express';

const STORES = vi.hoisted(
  () =>
    [
      { id: 'closed-a', slug: 'closed-a', status: 'inactive' },
      { id: 'closed-b', slug: 'closed-b', status: 'inactive' },
      { id: 'open-c', slug: 'open-c', status: 'active' },
      { id: 'suspended-d', slug: 'suspended-d', status: 'suspended' },
    ] as Array<{ id: string; slug: string; status: string }>
);
const redisData = vi.hoisted(() => new Map<string, unknown>());
const snapshots = vi.hoisted(() => [] as string[]);

vi.mock('@api/lib/definer', () => ({
  lookupStore: async (
    match: { id?: string; slug?: string; domain?: string },
    statuses: string[] = ['active']
  ) => {
    const hit = STORES.find(
      s => (match.id ? s.id === match.id : s.slug === match.slug) && statuses.includes(s.status)
    );
    return hit ? { id: hit.id, status: hit.status } : null;
  },
  resolveStoreId: async (match: { slug?: string }) =>
    STORES.find(s => s.slug === match.slug && s.status === 'active')?.id ?? null,
}));
vi.mock('@api/services/redis.service', () => ({
  redis: { get: async (key: string) => redisData.get(key) ?? null },
}));
vi.mock('@api/lib/edge-gens', () => ({
  captureEdgeSnapshot: async (_req: unknown, id: string) => void snapshots.push(id),
  edgeSnapshotOf: () => ({ storeId: 'x', host: 'x', gens: 'g' }),
  EDGE_CLASS_HEADER: 'x-ebda-edge-class',
  EDGE_FILL_HEADER: 'x-ebda-edge-fill',
}));

const TOKEN = 'tok_owner_abcdefghijklmnop';
const key = (storeId: string) => `builder-preview:${storeId}:${TOKEN}`;

function req(
  opts: {
    method?: string;
    url?: string;
    storeId?: string;
    host?: string;
    token?: string | null;
  } = {}
): Request {
  const headers: Record<string, string> = {};
  if (opts.storeId !== undefined) headers['x-store-id'] = opts.storeId;
  if (opts.host !== undefined) headers['x-store-domain'] = opts.host;
  if (opts.token !== null) headers['x-builder-preview-token'] = opts.token ?? TOKEN;
  const url = opts.url ?? '/api/v1/public/products?limit=8';
  return { method: opts.method ?? 'GET', originalUrl: url, url, headers } as unknown as Request;
}

async function resolve(r: Request): Promise<string | undefined> {
  const { resolvePublicStoreId } = await import('@api/utils/store-helpers');
  return resolvePublicStoreId(r);
}

beforeEach(() => {
  redisData.clear();
  snapshots.length = 0;
  redisData.set(key('closed-a'), { pageKey: 'home', userId: 'owner-a' });
  redisData.set(key('closed-b'), { pageKey: 'home', userId: 'owner-b' });
});

describe('owner preview of a closed shop: the resolver', () => {
  it('the owner token opens the catalogue reads of its own closed shop, with no edge snapshot', async () => {
    for (const url of [
      '/api/v1/public/products?limit=8',
      '/api/v1/public/products/gold-ring',
      '/api/v1/public/categories',
      '/api/v1/public/tags',
    ])
      expect(await resolve(req({ url, storeId: 'closed-a', host: 'closed-a.ebda.app' }))).toBe(
        'closed-a'
      );
    expect(await resolve(req({ host: 'closed-a.ebda.app' }))).toBe('closed-a');
    expect(snapshots).toEqual([]);
  });

  it('without the token a closed shop stays unresolved (a shopper)', async () => {
    expect(await resolve(req({ storeId: 'closed-a', token: null }))).toBeUndefined();
    expect(await resolve(req({ host: 'closed-a.ebda.app', token: null }))).toBeUndefined();
  });

  it('an expired token (its Redis entry is gone) is refused', async () => {
    redisData.delete(key('closed-a'));
    expect(await resolve(req({ storeId: 'closed-a' }))).toBeUndefined();
  });

  it('a token without its minting user is refused (bound to store AND user)', async () => {
    redisData.set(key('closed-a'), { pageKey: 'home' });
    expect(await resolve(req({ storeId: 'closed-a' }))).toBeUndefined();
  });

  it('a token minted for another store never opens this one', async () => {
    redisData.delete(key('closed-a')); // only store B holds this token
    expect(await resolve(req({ storeId: 'closed-a' }))).toBeUndefined();
    expect(await resolve(req({ host: 'closed-a.ebda.app' }))).toBeUndefined();
  });

  it('the id and the host must name the same store', async () => {
    expect(await resolve(req({ storeId: 'closed-b', host: 'closed-a.ebda.app' }))).toBeUndefined();
    expect(await resolve(req({ storeId: 'nope', host: 'closed-a.ebda.app' }))).toBeUndefined();
  });

  it('never a write, never a route outside the catalogue reads', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
      expect(await resolve(req({ method, storeId: 'closed-a' }))).toBeUndefined();
    for (const url of [
      '/api/v1/public/cart/items',
      '/api/v1/public/orders',
      '/api/v1/public/newsletter/subscribe',
      '/api/v1/public/products/gold-ring/reviews',
      '/api/v1/public/products-export',
    ])
      expect(await resolve(req({ url, storeId: 'closed-a' }))).toBeUndefined();
  });

  it('an allowed path smuggled in the query string of a disallowed endpoint is refused', async () => {
    for (const url of [
      '/api/v1/orders?x=/public/products',
      '/api/v1/public/orders?next=/public/products/gold-ring',
      '/api/v1/admin/stores?redirect=/public/categories',
      '/api/v1/public/cart/items#/public/tags',
      '/other/public/products',
      '/api/v1/public/products//extra',
    ])
      expect(await resolve(req({ url, storeId: 'closed-a' }))).toBeUndefined();
  });

  it('an allowed path keeps working with any query string', async () => {
    for (const url of [
      '/api/v1/public/products?limit=8&q=/public/orders',
      '/api/v1/public/categories/?page=2',
      '/api/v1/public/products/gold-ring?x=1',
    ])
      expect(await resolve(req({ url, storeId: 'closed-a' }))).toBe('closed-a');
  });

  it('a cart or order path is never a catalogue read, with or without a query string', async () => {
    for (const url of [
      '/api/v1/public/cart',
      '/api/v1/public/cart?x=/public/products',
      '/api/v1/public/orders/123',
      '/api/v1/public/checkout?from=/public/products',
    ])
      expect(await resolve(req({ url, storeId: 'closed-a' }))).toBeUndefined();
  });

  it('only a CLOSED (inactive) shop: a suspended shop stays refused even with a valid owner token', async () => {
    redisData.set(key('suspended-d'), { pageKey: 'home', userId: 'owner-d' });
    expect(await resolve(req({ storeId: 'suspended-d' }))).toBeUndefined();
    expect(await resolve(req({ host: 'suspended-d.ebda.app' }))).toBeUndefined();
  });

  it('an open shop resolves exactly as before (snapshot taken), with or without a token', async () => {
    expect(await resolve(req({ storeId: 'open-c', token: null }))).toBe('open-c');
    expect(snapshots).toEqual(['open-c']);
  });
});

describe('owner preview: never stored by a shared cache', () => {
  function res(headers: Record<string, string>) {
    const set = new Map<string, string>();
    const vary: string[] = [];
    return {
      set,
      vary,
      r: {
        req: { headers },
        setHeader: (k: string, v: string) => void set.set(k.toLowerCase(), v),
        vary: (v: string) => void vary.push(v.toLowerCase()),
      } as unknown as Response,
    };
  }

  it('a read made with the canvas token answers private, no-store, varies on it, no edge fill', async () => {
    const { setEdgeCache } = await import('@api/lib/edge-cache');
    const out = res({ 'x-store-id': 'closed-a', 'x-builder-preview-token': TOKEN });
    setEdgeCache(out.r, { sMaxAge: 120, staleWhileRevalidate: 600 });
    expect(out.set.get('cache-control')).toBe('private, no-store');
    expect(out.vary).toContain('x-builder-preview-token');
    expect(out.set.has('x-ebda-edge-fill')).toBe(false);
  });

  it('the same read without the token stays public (unchanged)', async () => {
    const { setEdgeCache } = await import('@api/lib/edge-cache');
    const out = res({ 'x-store-id': 'open-c' });
    setEdgeCache(out.r, { sMaxAge: 120, staleWhileRevalidate: 600 });
    expect(out.set.get('cache-control')).toMatch(/^public, s-maxage=120/);
  });

  it('the Worker edge layer never keys a request that carries the token', async () => {
    const { publicEdgeKey } = await import('@api/cf/public-edge-cache');
    const url = 'https://api.ebda.app/api/v1/public/products?limit=8';
    expect(
      publicEdgeKey(new Request(url, { headers: { 'x-store-domain': 'closed-a.ebda.app' } }))
    ).not.toBeNull();
    expect(
      publicEdgeKey(
        new Request(url, {
          headers: { 'x-store-domain': 'closed-a.ebda.app', 'x-builder-preview-token': TOKEN },
        })
      )
    ).toBeNull();
  });
});

describe('storefront: the canvas catalogue fetch', () => {
  it('forwards the token and skips the Next data cache; without one nothing changes', async () => {
    const { catalogueCache, withOwnerPreview } =
      await import('../../apps/web/src/lib/owner-preview-fetch');
    expect(catalogueCache(60, ['products:s'], TOKEN)).toEqual({ cache: 'no-store' });
    expect(catalogueCache(60, ['products:s'])).toEqual({
      next: { revalidate: 60, tags: ['products:s'] },
    });
    expect(withOwnerPreview({ 'X-Store-ID': 's' }, TOKEN)).toEqual({
      'X-Store-ID': 's',
      'x-builder-preview-token': TOKEN,
    });
    expect(withOwnerPreview({ 'X-Store-ID': 's' })).toEqual({ 'X-Store-ID': 's' });
  });
});
