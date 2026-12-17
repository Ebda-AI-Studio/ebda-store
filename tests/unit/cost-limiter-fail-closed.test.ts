/**
 * COST-LIMITS-1216: the limiters on the COST-BEARING public routes (search, cart, checkout's write limiter) fail CLOSED when the AuthState Durable Object
 * errors, with a small per-instance allowance so a blip does not take checkout down. Plain public reads stay fail-open.
 * Each case below fails if the cost-bearing handling in `cf/rate-limit-store.ts` is removed (the request is then served without any limit).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { rateLimit } from 'express-rate-limit';
import {
  CfRateLimitStore,
  FAIL_CLOSED_HITS,
  LOCAL_ALLOWANCE,
  LOCAL_ALLOWANCE_PER_IP,
  RL_COST_BEARING_PREFIXES,
  failsOpen,
  isCostBearing,
  resetLocalAllowance,
  runWithClientIp,
} from '../../apps/api/src/cf/rate-limit-store';
import { clearCfBindings, setCfBindings, type CfBindings } from '../../apps/api/src/cf/bindings';

vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A Durable Object that throws an ordinary error (overloaded, reset), not the timeout. */
function brokenAuthState() {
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
}

const app = (name: string, limit = 30) => {
  const a = express();
  a.use(
    rateLimit({
      windowMs: 60_000,
      limit,
      standardHeaders: true,
      legacyHeaders: false,
      passOnStoreError: true,
      store: new CfRateLimitStore(`rl:${name}:`),
      message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many' } },
      validate: false,
    })
  );
  a.post('/x', (_req, res) => void res.status(200).json({ ok: true }));
  return a;
};

beforeEach(() => resetLocalAllowance());
afterEach(() => clearCfBindings());

describe('classification', () => {
  it('search, cart and the checkout limiter are cost-bearing and no longer fail open', () => {
    expect([...RL_COST_BEARING_PREFIXES].sort()).toEqual(
      ['rl:cart:', 'rl:checkout-write:', 'rl:public-search:'].sort()
    );
    for (const k of ['rl:public-search:1.2.3.4', 'rl:cart:s1', 'rl:checkout-write:u1']) {
      expect(isCostBearing(k), k).toBe(true);
      expect(failsOpen(k), k).toBe(false);
    }
    for (const k of ['rl:public:1.2.3.4', 'rl:public-tenant:t', 'rl:store-resolve:ip']) {
      expect(isCostBearing(k), k).toBe(false);
      expect(failsOpen(k), k).toBe(true);
    }
  });
});

describe('on a Durable Object error', () => {
  it.each(['cart', 'public-search', 'checkout-write'])(
    "%s: the first %i requests of an isolate are served, the next is the limiter's own 429",
    async name => {
      brokenAuthState();
      const a = app(name);
      for (let i = 0; i < LOCAL_ALLOWANCE; i++)
        expect((await request(a).post('/x')).status, `${name} #${i + 1}`).toBe(200);
      const blocked = await request(a).post('/x');
      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe('RATE_LIMITED');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    }
  );

  it('a plain public read still fails OPEN: served every time, no limit', async () => {
    brokenAuthState();
    const a = app('public');
    for (let i = 0; i < LOCAL_ALLOWANCE + 5; i++)
      expect((await request(a).post('/x')).status).toBe(200);
  });

  it("the allowance is per client address: one noisy client does not spend another client's", async () => {
    brokenAuthState();
    const store = new CfRateLimitStore('rl:cart:');
    store.init({ windowMs: 60_000 } as never);
    await runWithClientIp('203.0.113.1', async () => {
      for (let i = 0; i < LOCAL_ALLOWANCE_PER_IP; i++) await store.increment('noisy');
      expect((await store.increment('noisy')).totalHits).toBe(FAIL_CLOSED_HITS);
      // a different limiter key (a caller-chosen session value) from the same address is still the same allowance
      expect((await store.increment('another-session')).totalHits).toBe(FAIL_CLOSED_HITS);
    });
    await runWithClientIp('203.0.113.2', async () => {
      expect((await store.increment('quiet')).totalHits).toBeLessThan(FAIL_CLOSED_HITS);
    });
  });

  it('when the counter works the allowance is not used: the real count decides', async () => {
    setCfBindings({
      AUTH_STATE: {
        idFromName: (n: string) => n,
        get: () => ({ apply: async () => [[1, Date.now() + 60_000]] }),
      },
    } as unknown as CfBindings);
    const store = new CfRateLimitStore('rl:cart:');
    store.init({ windowMs: 60_000 } as never);
    expect((await store.increment('k')).totalHits).toBe(1);
  });
});
