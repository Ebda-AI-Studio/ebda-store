/**
 * PERF-RL-PLAN (DO calls per request): the request-level limiter prefetch plans only the limiters that will run.
 *
 * It walks the API router with each layer's own path, so the public family's predicates (`/store/resolve` is native,
 * `/products` is a cached catalogue read) see `/store/resolve` and `/products`, never the full `/api/v1/public/...` path
 * they never matched. Before: a store resolve prefetched `rl:public` + `rl:public-tenant` + the miss peek, none of which ran
 * (all three of its limiters are native), and sent the two hits back after the response; a browser catalogue read did the
 * same with the two public hits (it only needs the miss peek).
 *
 * Limits are unchanged: same keys, same maxima. Every touched route is still refused over its limit (native bindings, the
 * store-miss counter, and the exact Durable Object limiters when a store does not resolve or a binding is missing).
 * Runs the real limiters (security.ts) through express on Node with `isWorkers` forced on and an in-process AuthState.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { AuthStateStore, type Op } from '@api/cf/auth-state-core';
import { createSqlite } from '../helpers/sqlite-sql';

vi.mock('@api/lib/runtime', () => ({ isWorkers: true }));
// The store the public router resolved (publicStoreContext in production): the `x-store-id` of a known store, else none.
const KNOWN = new Set(['store-1']);
vi.mock('@api/utils/store-helpers', async orig => ({
  ...(await orig<typeof import('@api/utils/store-helpers')>()),
  resolvePublicStoreId: async (req: Request) => {
    const id = req.headers['x-store-id'];
    return typeof id === 'string' && KNOWN.has(id) ? id : undefined;
  },
}));

const { clearCfBindings, setCfBindings } = await import('@api/cf/bindings');
const { applyOn } = await import('@api/cf/auth-state-client');
const security = await import('@api/middleware/security');
const { prefetchRequestLimits, raiseHeldBodyError } =
  await import('@api/middleware/request-limit-prefetch');
const { prefetchPublicLimits } = await import('@api/middleware/public-limit-prefetch');
const { publicReadLimit } = await import('@api/middleware/public-read-limit');
const { storeResolveLimit } = await import('@api/middleware/store-resolve-native');
const { publicTenantKey } = await import('@api/middleware/public-limiter-keys');
const { inParallel } = await import('@api/lib/run-in-parallel');
const { setResolvedStoreId } = await import('@api/utils/resolved-store');

/** In-process AuthState: one sqlite-backed store per shard; records every call. */
class FakeAuthState {
  readonly stores = new Map<string, AuthStateStore>();
  calls: Array<{ shard: string; ops: Op[] }> = [];
  idFromName(name: string) {
    return name;
  }
  get(id: unknown) {
    const name = String(id);
    if (!this.stores.has(name)) this.stores.set(name, new AuthStateStore(createSqlite()));
    const store = this.stores.get(name)!;
    return {
      apply: async (ops: Op[]) => {
        this.calls.push({ shard: name, ops });
        await new Promise(r => setTimeout(r, 2));
        return ops.map(op => store.run(op, Date.now()));
      },
    } as never;
  }
  /** Rate-limit round trips (any op on an `rl:` key), the `unhit` give-backs included. */
  limiterCalls() {
    return this.calls.filter(c => c.ops.some(op => String(op[1] ?? '').startsWith('rl:')));
  }
}

/** A Workers Rate Limiting binding that allows `max` calls per key. */
function nativeBinding(max = 1_000) {
  const counts = new Map<string, number>();
  const calls: string[] = [];
  return {
    calls,
    limit: async ({ key }: { key: string }) => {
      calls.push(key);
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= max };
    },
  };
}

let as: FakeAuthState;
type Native = ReturnType<typeof nativeBinding>;
let ipBinding: Native;
let resolveBinding: Native;
function bind(native = true) {
  as = new FakeAuthState();
  ipBinding = nativeBinding();
  resolveBinding = nativeBinding(30);
  setCfBindings({
    AUTH_STATE: as,
    ...(native
      ? {
          PUBLIC_IP_LIMITER: ipBinding,
          PUBLIC_TENANT_LIMITER: nativeBinding(),
          STORE_RESOLVE_LIMITER: resolveBinding,
          STORE_MISS_LIMITER: nativeBinding(20),
        }
      : {}),
  } as never);
}
beforeEach(() => bind());
afterEach(() => clearCfBindings());

const never = () => false;
// The public router family exactly as public.routes.ts mounts it (the tenant limiter with its production key and limit; the
// exported instance is skipped under vitest).
const tenantLimiter = security.plannedRateLimit('public-tenant', {
  windowMs: 60 * 1000,
  max: 6000,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: true,
  skip: never,
  keyGenerator: publicTenantKey,
});
function app() {
  const pub = express.Router();
  pub.use(prefetchPublicLimits);
  pub.use(publicReadLimit(inParallel(security.publicLimiter, tenantLimiter)));
  pub.use(security.createStoreMissLimiter({ skip: never }));
  pub.use('/products', security.whenSearching(security.publicSearchLimiter));
  pub.get('/store/resolve', storeResolveLimit(security.storeResolveLimiter), (_req, res) => {
    res.json({ ok: true });
  });
  pub.get('/products', (_req, res) => void res.json({ ok: true }));
  pub.get('/products/:slug', (_req, res) => void res.json({ ok: true }));
  const api = express.Router();
  // publicStoreContext stand-in: the resolved store id before the limiters (public-limiter-keys.ts publicTenantKey)
  api.use('/public', (req: Request, _res: Response, next: NextFunction) => {
    const id = req.headers['x-store-id'];
    if (typeof id === 'string' && KNOWN.has(id)) setResolvedStoreId(req, id);
    next();
  });
  api.use('/public', pub);

  const a = express();
  a.set('trust proxy', 1);
  const jsonBody = express.json();
  const global = security.plannedRateLimit('global', {
    windowMs: 15 * 60 * 1000,
    max: 200,
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: true,
    skip: (req: Request) => ['GET', 'HEAD', 'OPTIONS'].includes(req.method),
  });
  a.use(
    prefetchRequestLimits({
      global,
      router: api,
      mount: '/api/v1',
      jsonBody,
      prepare: () => undefined,
    })
  );
  a.use(global);
  a.use(raiseHeldBodyError, jsonBody);
  a.use('/api/v1', api);
  return a;
}

const settle = () => new Promise(r => setTimeout(r, 40)); // the `unhit` give-back runs after the response
async function get(path: string, ip: string, headers: Record<string, string> = {}) {
  const res = await request(app())
    .get(`/api/v1/public${path}`)
    .set('x-forwarded-for', ip)
    .set(headers);
  await settle();
  return res;
}
async function preset(key: string, n: number) {
  await applyOn(
    key,
    Array.from({ length: n }, () => ['hit', key, 60_000] as Op)
  );
  as.calls = [];
}
const shopper = { 'x-store-id': 'store-1' };

describe('AuthState calls per public read (native bindings present)', () => {
  it('store resolve: no AuthState limiter call at all (all three of its limiters are native)', async () => {
    const res = await get('/store/resolve', '203.0.113.10');
    expect(res.status).toBe(200);
    expect(as.limiterCalls()).toEqual([]);
    expect(resolveBinding.calls).toEqual(['resolve:203.0.113.10']);
  });

  it('browser catalogue read: ONE AuthState call (the store-miss peek), no hits and no give-back', async () => {
    for (const path of [
      '/products',
      '/products?limit=24',
      '/products?featured=true&limit=8',
      '/products/abaya',
    ]) {
      as.calls = [];
      const res = await get(path, '203.0.113.11', shopper);
      expect(res.status).toBe(200);
      const calls = as.limiterCalls();
      expect(calls).toHaveLength(1);
      expect(calls[0].ops.map(op => op[0])).toEqual(['get', 'pttl']);
      expect(calls[0].ops[0][1]).toBe('rl:store-miss:203.0.113.11');
      expect(calls.some(c => c.ops.some(op => op[0] === 'unhit'))).toBe(false);
    }
  });

  it('a read the native path does not serve (search) keeps the exact limiters, prefetched in one call, nothing given back', async () => {
    const res = await get('/products?search=abaya', '203.0.113.12', shopper);
    expect(res.status).toBe(200);
    const calls = as.limiterCalls();
    // one call per shard (the tenant key lives on the store's shard), sent together before the limiters ran
    expect(new Set(calls.map(c => c.shard)).size).toBe(calls.length);
    expect(calls.some(c => c.ops.some(op => op[0] === 'unhit'))).toBe(false);
    const keys = calls.flatMap(c => c.ops.map(op => `${op[0]} ${String(op[1])}`));
    expect(keys).toEqual(
      expect.arrayContaining([
        'hit rl:public:203.0.113.12',
        'hit rl:public-tenant:t:store-1',
        'hit rl:public-search:203.0.113.12',
        'get rl:store-miss:203.0.113.12',
      ])
    );
  });
});

describe('limits still refuse (same keys, same maxima)', () => {
  it('store resolve over its native per-address limit: 429', async () => {
    for (let i = 0; i < 30; i++)
      expect((await get('/store/resolve', '198.51.100.1')).status).toBe(200);
    const over = await get('/store/resolve', '198.51.100.1');
    expect(over.status).toBe(429);
    expect(over.body.error.message).toBe('Too many store resolution requests.');
    expect(as.limiterCalls()).toEqual([]);
  });

  it('catalogue read over the native per-address limit: 429', async () => {
    ipBinding.limit = async () => ({ success: false });
    const over = await get('/products', '198.51.100.2', shopper);
    expect(over.status).toBe(429);
  });

  it('catalogue read over the store-miss limit (the one planned peek): 429', async () => {
    await preset('rl:store-miss:198.51.100.3', 20);
    const over = await get('/products/abaya', '198.51.100.3', shopper);
    expect(over.status).toBe(429);
  });

  it('a catalogue read whose store does not resolve still counts on the exact DO limiter and is refused over 300', async () => {
    await preset('rl:public:198.51.100.4', 300);
    const over = await get('/products', '198.51.100.4', { 'x-store-id': 'unknown-store' });
    expect(over.status).toBe(429);
    // counted directly (it was not prefetched): the hit went to the DO, after the planned peek
    expect(
      as
        .limiterCalls()
        .some(c => c.ops.some(op => op[0] === 'hit' && op[1] === 'rl:public:198.51.100.4'))
    ).toBe(true);
  });

  it('with the native bindings missing, store resolve and catalogue reads use the exact DO limiters and refuse over them', async () => {
    bind(false);
    const r = await get('/products', '198.51.100.5', shopper);
    expect(r.status).toBe(200);
    // planned (prefetched) exactly as before: hits + peek, one call per shard, nothing given back
    expect(new Set(as.limiterCalls().map(c => c.shard)).size).toBe(as.limiterCalls().length);
    expect(as.limiterCalls().some(c => c.ops.some(op => op[0] === 'unhit'))).toBe(false);
    await preset('rl:store-resolve:198.51.100.6', 30);
    expect((await get('/store/resolve', '198.51.100.6')).status).toBe(429);
    await preset('rl:public:198.51.100.7', 300);
    expect((await get('/products', '198.51.100.7', shopper)).status).toBe(429);
  });
});
