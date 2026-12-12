/**
 * Register row 769 follow-up (test-only). POST /auth/forgot-password must not tell a caller whether an address has an account by how its
 * limiters behave. The two email-keyed limiters on that route (authEmailAddressLimiter, then resetEmailLimiter) have to trip on the SAME
 * call number for a repeated unknown address and a repeated known one, with byte-identical 429 bodies, whatever the handler answered.
 *
 * Production runtime (M11): the limiters are NOT skipped. `skipForLoadTestOrTests` is decided from NODE_ENV / VITEST when security.ts
 * loads, so this suite loads a fresh copy of it with both cleared (the exported singletons are then the real, un-skipped ones).
 * A guard half pins the options and key functions: nothing but the normalised email (+ storeId for resetEmailLimiter) may reach a key,
 * and neither limiter may skip successful or failed requests (that would make the counter depend on whether the account exists).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Request } from 'express';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

type Security = typeof import('../../apps/api/src/middleware/security');
let sec: Security;
let server: Server;
let base: string;
const KNOWN = 'known.owner@example.com';
const known = new Set([KNOWN]);

beforeAll(async () => {
  const prev = { NODE_ENV: process.env.NODE_ENV, VITEST: process.env.VITEST };
  process.env.NODE_ENV = 'development';
  delete process.env.VITEST;
  vi.resetModules();
  try {
    sec = await import('../../apps/api/src/middleware/security');
  } finally {
    if (prev.NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev.NODE_ENV;
    if (prev.VITEST !== undefined) process.env.VITEST = prev.VITEST;
  }
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  const generic = {
    success: true,
    data: { message: 'If an account exists, a reset link has been sent.' },
  };
  // the route's own chain for the two email-keyed limiters, then a handler whose STATUS depends on existence
  // (the real route answers 200 for both; a different status here is what a skip-successful / skip-failed mutation would react to)
  app.post('/same', sec.authEmailAddressLimiter, sec.resetEmailLimiter, (_req, res) =>
    res.json(generic)
  );
  app.post('/differs', sec.authEmailAddressLimiter, sec.resetEmailLimiter, (req, res) =>
    res.status(known.has(String(req.body.email).toLowerCase()) ? 200 : 404).json(generic)
  );
  await new Promise<void>(r => {
    server = app.listen(0, r);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>(r => server.close(() => r())));

async function hammer(route: string, email: string, calls: number) {
  const out: Array<{ status: number; raw: string }> = [];
  for (let i = 0; i < calls; i++) {
    // a new source IP every call: the per-IP limiter must not be what trips
    const r = await fetch(base + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.${i}.${i + 1}` },
      body: JSON.stringify({ email }),
    });
    out.push({ status: r.status, raw: Buffer.from(await r.arrayBuffer()).toString('hex') });
  }
  return out;
}

describe('the email limiters are blind to whether the account exists', () => {
  it.each(['/same', '/differs'])(
    '%s: a repeated unknown and a repeated known address 429 on the same call, with identical bytes',
    async route => {
      const unknown = await hammer(route, `nobody.${route.slice(1)}@example.com`, 8);
      const seeded = await hammer(
        route,
        route === '/same' ? KNOWN.replace('known', 'k2') : KNOWN,
        8
      );
      // /same: the handler answers alike (baseline). /differs: the handler answers 200 for the known address and 404 for the unknown one.
      const sig = (c: Array<{ status: number }>) =>
        c.map(x => (x.status === 429 ? 429 : 'handler'));
      expect(sig(unknown)).toEqual(sig(seeded)); // 429 on exactly the same calls
      const trip = unknown.findIndex(c => c.status === 429);
      expect(trip, 'the limiter never tripped: the test would pass against a missing limiter').toBe(
        3
      ); // max 3 per hour: the 4th call
      expect(unknown[trip].raw).toBe(seeded[trip].raw);
      // every call from the trip on is the same refusal for both addresses, byte for byte (the 4th-6th are the per-account limiter's
      // message, the 7th and 8th the address-wide limiter's: two different bodies, but never a different one per address)
      for (let i = trip; i < 8; i++) expect(unknown[i].raw, `call ${i + 1}`).toBe(seeded[i].raw);
      expect(new Set(unknown.slice(trip).map(c => c.raw)).size).toBe(2);
      // calls before the trip carry the handler's answer (identical body whatever the status)
      expect(unknown[0].raw).toBe(seeded[0].raw);
    }
  );
});

describe('guard: what may reach the keys and the options of the two email limiters', () => {
  const src = readFileSync(
    path.resolve(__dirname, '../../apps/api/src/middleware/security.ts'),
    'utf8'
  );
  const block = (from: string, to: string) => {
    const a = src.indexOf(from);
    const b = src.indexOf(to, a);
    expect(a, from).toBeGreaterThan(-1);
    expect(b, to).toBeGreaterThan(a);
    return src.slice(a, b);
  };
  const resetOptions = block(
    'export function createResetEmailLimiter',
    'export const resetEmailLimiter'
  );
  const addressOptions = block(
    'export const authEmailAddressLimiter',
    'Rate-limit bucket for `POST /auth/verify-email`'
  );

  it.each([
    ['resetEmailLimiter', () => resetOptions],
    ['authEmailAddressLimiter', () => addressOptions],
  ])(
    '%s never skips successful or failed requests (the count must not depend on the outcome)',
    (_n, get) => {
      expect(get()).not.toMatch(/skipSuccessfulRequests|skipFailedRequests|requestWasSuccessful/);
      expect(get()).toMatch(/keyGenerator:/);
    }
  );

  const key = (fn: (r: Request) => string, body: unknown, extra: Record<string, unknown> = {}) =>
    fn({ body, ...extra } as unknown as Request);
  it('authEmailAddressLimiterKey depends only on the normalised email', async () => {
    const f = (await import('../../apps/api/src/middleware/security')).authEmailAddressLimiterKey;
    expect(key(f, { email: ' A@X.com ' })).toBe('auth-email-any-a@x.com');
    const base = key(f, { email: 'a@x.com' });
    for (const noise of [
      { storeId: 's1' },
      { exists: true },
      { userExists: true },
      { found: true },
      { accountFound: 1 },
    ])
      expect(key(f, { email: 'a@x.com', ...noise }), JSON.stringify(noise)).toBe(base);
    expect(
      key(
        f,
        { email: 'a@x.com' },
        { ip: '1.2.3.4', headers: { 'x-account-exists': '1' }, user: { id: 7 } }
      )
    ).toBe(base);
  });
  it('resetEmailLimiterKey depends only on the normalised email and the storeId', async () => {
    const f = (await import('../../apps/api/src/middleware/security')).resetEmailLimiterKey;
    expect(key(f, { email: ' A@X.com ' })).toBe('reset-email-platform-a@x.com');
    expect(key(f, { email: 'a@x.com', storeId: ' S1 ' })).toBe('reset-email-s1-a@x.com');
    const base = key(f, { email: 'a@x.com', storeId: 's1' });
    for (const noise of [
      { exists: true },
      { userExists: true },
      { found: true },
      { accountFound: 1 },
      { role: 'owner' },
    ])
      expect(key(f, { email: 'a@x.com', storeId: 's1', ...noise }), JSON.stringify(noise)).toBe(
        base
      );
    expect(
      key(
        f,
        { email: 'a@x.com', storeId: 's1' },
        { ip: '1.2.3.4', headers: { 'x-account-exists': '1' }, user: { id: 7 } }
      )
    ).toBe(base);
  });
});
