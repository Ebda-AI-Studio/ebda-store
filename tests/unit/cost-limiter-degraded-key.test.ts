/**
 * COST-LIMITS-1216: while a cost-bearing limiter cannot read its counter, the small per-isolate allowance is keyed on the limiter prefix and the
 * client address, never on a value the caller picks (the cart key can be the session header). One bounded map per prefix: a full map drops only
 * expired entries and then refuses unseen keys; it is never cleared, so filling it does not hand out fresh allowances.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  LOCAL_ALLOWANCE_MAX_KEYS_PER_PREFIX,
  LOCAL_ALLOWANCE_PER_IP,
  resetLocalAllowance,
  runWithClientIp,
  takeLocalAllowance,
} from '@api/cf/rate-limit-store';

const WINDOW = 60_000;
beforeEach(() => resetLocalAllowance());

describe('degraded allowance is keyed on prefix + client address', () => {
  it('changing the limiter key (the session header) does not give a fresh allowance', () => {
    runWithClientIp('203.0.113.9', () => {
      let allowed = 0;
      for (let i = 0; i < LOCAL_ALLOWANCE_PER_IP + 20; i++)
        if (takeLocalAllowance(`rl:cart:session-${i}`, WINDOW, 1000)) allowed++;
      expect(allowed).toBe(LOCAL_ALLOWANCE_PER_IP);
    });
  });

  it('another address, and another prefix, have their own allowance', () => {
    runWithClientIp('203.0.113.9', () => {
      for (let i = 0; i < LOCAL_ALLOWANCE_PER_IP; i++)
        takeLocalAllowance('rl:cart:a', WINDOW, 1000);
      expect(takeLocalAllowance('rl:cart:a', WINDOW, 1000)).toBe(false);
      expect(takeLocalAllowance('rl:public-search:a', WINDOW, 1000)).toBe(true);
    });
    runWithClientIp('203.0.113.10', () => {
      expect(takeLocalAllowance('rl:cart:a', WINDOW, 1000)).toBe(true);
    });
  });

  it('a full map is not cleared: an address already counted keeps its count, an unseen one is refused', () => {
    runWithClientIp('198.51.100.1', () => {
      for (let i = 0; i < LOCAL_ALLOWANCE_PER_IP; i++)
        takeLocalAllowance('rl:cart:x', WINDOW, 1000);
    });
    for (let n = 0; n < LOCAL_ALLOWANCE_MAX_KEYS_PER_PREFIX; n++)
      runWithClientIp(`192.0.2.${n}`, () => takeLocalAllowance('rl:cart:x', WINDOW, 1000));
    // the map is full of live entries: a new address is refused, and the first address is still over its allowance
    expect(
      runWithClientIp('203.0.113.200', () => takeLocalAllowance('rl:cart:x', WINDOW, 1500))
    ).toBe(false);
    expect(
      runWithClientIp('198.51.100.1', () => takeLocalAllowance('rl:cart:x', WINDOW, 1500))
    ).toBe(false);
  });

  it('expired entries are dropped to make room', () => {
    for (let n = 0; n < LOCAL_ALLOWANCE_MAX_KEYS_PER_PREFIX; n++)
      runWithClientIp(`192.0.2.${n}`, () => takeLocalAllowance('rl:cart:x', WINDOW, 1000));
    expect(
      runWithClientIp('203.0.113.200', () => takeLocalAllowance('rl:cart:x', WINDOW, 1000 + WINDOW))
    ).toBe(true);
  });

  it('with no address in scope the prefix has one shared small allowance', () => {
    let allowed = 0;
    for (let i = 0; i < 40; i++) if (takeLocalAllowance(`rl:cart:k${i}`, WINDOW, 1000)) allowed++;
    expect(allowed).toBeLessThan(LOCAL_ALLOWANCE_PER_IP);
  });
});

describe('the request carries its address into the allowance', () => {
  it('the middleware puts the client address in scope, and app.ts mounts it before the global limiter', async () => {
    const { default: express } = await import('express');
    const { default: request } = await import('supertest');
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { rateLimitClientIp } = await import('@api/middleware/rate-limit-client-ip');
    const app = express();
    app.use(rateLimitClientIp);
    app.get('/x', (_req, res) => {
      let allowed = 0;
      for (let i = 0; i < LOCAL_ALLOWANCE_PER_IP + 5; i++)
        if (takeLocalAllowance(`rl:cart:s${i}`, WINDOW, 1000)) allowed++;
      res.json({ allowed });
    });
    expect((await request(app).get('/x')).body.allowed).toBe(LOCAL_ALLOWANCE_PER_IP);
    const src = readFileSync(join(__dirname, '../../apps/api/src/app.ts'), 'utf8');
    expect(src.indexOf('app.use(rateLimitClientIp)')).toBeGreaterThan(0);
    expect(src.indexOf('app.use(rateLimitClientIp)')).toBeLessThan(
      src.indexOf('app.use(globalLimiter)')
    );
  });
});
