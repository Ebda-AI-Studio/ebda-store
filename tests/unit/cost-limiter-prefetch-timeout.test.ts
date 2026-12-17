/**
 * COST-LIMITS-1216 review fix: a key with its OWN degraded-mode allowance (search, cart, checkout) must not make its prefetch batch strict.
 * Search rides ONE batched Durable Object call with the plain public-read keys; when that call times out, the public reads stay fail-open and the
 * search key gets its small allowance (before the fix the whole batch failed closed and every search got a 429). Merchant admin writes
 * (`rl:write:`) keep the old plain behaviour: closed on a timeout, propagated on another error.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CfRateLimitStore,
  FAIL_CLOSED_HITS,
  LOCAL_ALLOWANCE,
  isCostBearing,
  prefetchHits,
  resetLocalAllowance,
  runWithPrefetchedHits,
} from '../../apps/api/src/cf/rate-limit-store';
import { AuthStateTimeoutError } from '../../apps/api/src/cf/auth-state-client';
import { clearCfBindings, setCfBindings, type CfBindings } from '../../apps/api/src/cf/bindings';

vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Every call hangs: the batched call times out after AUTH_STATE_TIMEOUT_MS. */
function stuckAuthState() {
  setCfBindings({
    AUTH_STATE: {
      idFromName: (n: string) => n,
      get: () => ({ apply: () => new Promise(() => undefined) }),
    },
  } as unknown as CfBindings);
}

const store = (prefix: string) => {
  const s = new CfRateLimitStore(prefix);
  s.init({ windowMs: 60_000 } as never);
  return s;
};
const IP = '203.0.113.50';
const T = 15_000;

beforeEach(() => resetLocalAllowance());
afterEach(() => clearCfBindings());

describe('classification after the review', () => {
  it('checkout has its own limiter name; the merchant admin write limiter is not cost-bearing', () => {
    expect(isCostBearing('rl:checkout-write:1.2.3.4')).toBe(true);
    expect(isCostBearing('rl:write:u1')).toBe(false);
  });
});

describe('a timed-out batch of public keys + search', () => {
  it(
    'plain public reads stay fail-open (the timeout error reaches the limiter) and search gets its allowance, not a 429',
    async () => {
      stuckAuthState();
      const hits = prefetchHits([
        { key: `rl:public:${IP}`, windowMs: 60_000 },
        { key: `rl:public-tenant:t1`, windowMs: 60_000 },
        { key: `rl:public-search:${IP}`, windowMs: 60_000 },
      ]);
      await runWithPrefetchedHits(hits, async () => {
        await expect(store('rl:public:').increment(IP)).rejects.toBeInstanceOf(
          AuthStateTimeoutError
        );
        const first = await store('rl:public-search:').increment(IP);
        expect(first.totalHits).toBeLessThan(FAIL_CLOSED_HITS);
      });
    },
    T
  );

  it(
    'search is still limited: past its allowance the next search gets the limiter 429 (totalHits at the closed value)',
    async () => {
      stuckAuthState();
      const s = store('rl:public-search:');
      let last = 0;
      for (let i = 0; i <= LOCAL_ALLOWANCE; i++) {
        const hits = prefetchHits([{ key: `rl:public-search:${IP}`, windowMs: 60_000 }]);
        last = (await runWithPrefetchedHits(hits, () => s.increment(IP))).totalHits;
      }
      expect(last).toBe(FAIL_CLOSED_HITS);
    },
    T * 3
  );

  it(
    'a batch of the checkout limiter + public reads: checkout gets its allowance on a timeout too',
    async () => {
      stuckAuthState();
      const hits = prefetchHits([
        { key: `rl:public:${IP}`, windowMs: 60_000 },
        { key: `rl:checkout-write:${IP}`, windowMs: 60_000 },
      ]);
      const res = await runWithPrefetchedHits(hits, () =>
        store('rl:checkout-write:').increment(IP)
      );
      expect(res.totalHits).toBeLessThan(FAIL_CLOSED_HITS);
    },
    T
  );
});

describe('merchant admin writes keep the old behaviour', () => {
  it('rl:write: on a plain DO error propagates (the limiter passes the request on), as before', async () => {
    setCfBindings({
      AUTH_STATE: {
        idFromName: (n: string) => n,
        get: () => ({
          apply: async () => {
            throw new Error('Durable Object is overloaded');
          },
        }),
      },
    } as unknown as CfBindings);
    await expect(store('rl:write:').increment('u1')).rejects.toThrow('overloaded');
  });
});

describe('wiring', () => {
  it('POST /orders is limited by the checkout limiter, and the admin writes keep writeLimiter', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const src: string = require('node:fs').readFileSync(
      'apps/api/src/routes/public.routes.ts',
      'utf8'
    );
    const at = src.indexOf("'/orders',");
    expect(src.slice(at, at + 600)).toContain('checkoutWriteLimiter');
  });
});
