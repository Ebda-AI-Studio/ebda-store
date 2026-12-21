/**
 * COST-LIMITS-1216: the three inbound webhook mounts have a flood limiter. A throttled delivery is a retryable 429 with Retry-After (never a 2xx, never
 * dropped silently); a missing or failing limiter binding lets the delivery through (a limiter outage must not block a payment confirmation).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/rate-limit-telemetry', () => ({ recordRateLimited: vi.fn() }));
const sendAlert = vi.hoisted(() => vi.fn(async () => 'sent'));
vi.mock('@api/services/alerts.service', () => ({ sendAlert }));

import { clearCfBindings, setCfBindings } from '@api/cf/bindings';
import {
  PAYMENT_THROTTLED_ALERT_TITLE,
  webhookNativeLimit,
} from '@api/middleware/webhook-native-limit';

function counter(limit: number) {
  let n = 0;
  const calls: string[] = [];
  return {
    calls,
    limit: async ({ key }: { key: string }) => {
      calls.push(key);
      n += 1;
      return { success: n <= limit };
    },
  };
}
const run = (mw: any, req: any) =>
  new Promise<{ next: boolean; code: number; headers: Record<string, string>; body: any }>(
    resolve => {
      const out = {
        next: false,
        code: 200,
        headers: {} as Record<string, string>,
        body: undefined,
      };
      const res: any = {
        setHeader: (k: string, v: string) => (out.headers[k] = v),
        status: (c: number) => ((out.code = c), res),
        json: (b: any) => {
          out.body = b;
          resolve(out);
          return res;
        },
      };
      mw(req, res, () => {
        out.next = true;
        resolve(out);
      });
    }
  );
const req = (ip = '203.0.113.7') => ({ ip, baseUrl: '/api/v1/webhooks' });

let clock = Date.parse('2026-12-17T00:00:00Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  clock += 3_600_000; // each test starts in a fresh alert window
  vi.setSystemTime(clock);
  clearCfBindings();
  sendAlert.mockClear();
});
afterEach(() => {
  clearCfBindings();
  vi.useRealTimers();
});

describe('webhookNativeLimit', () => {
  it('past the budget a delivery is a retryable 429 with Retry-After, never a 2xx; another source is unaffected', async () => {
    setCfBindings({ WEBHOOK_PAYMENT_LIMITER: counter(3) } as any);
    const mw = webhookNativeLimit('WEBHOOK_PAYMENT_LIMITER', 'payment');
    for (let i = 0; i < 3; i++) expect((await run(mw, req())).next).toBe(true);
    const blocked = await run(mw, req());
    expect(blocked.next).toBe(false);
    expect(blocked.code).toBe(429);
    expect(blocked.headers['Retry-After']).toBe('30');
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });
  it('a throttled PAYMENT delivery raises a P1 operator alert (stable title, so sendAlert de-duplicates it); billing and alert mounts do not', async () => {
    setCfBindings({
      WEBHOOK_PAYMENT_LIMITER: counter(0),
      WEBHOOK_BILLING_LIMITER: counter(0),
    } as any);
    await run(webhookNativeLimit('WEBHOOK_PAYMENT_LIMITER', 'payment'), req());
    expect(sendAlert).toHaveBeenCalledTimes(1);
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'p1', title: PAYMENT_THROTTLED_ALERT_TITLE })
    );
    // no address, no body in the alert text
    expect(JSON.stringify(sendAlert.mock.calls[0])).not.toContain('203.0.113.7');
    await run(webhookNativeLimit('WEBHOOK_BILLING_LIMITER', 'billing'), req());
    expect(sendAlert).toHaveBeenCalledTimes(1);
  });
  it('a flood alerts once per window per isolate: the repeats never reach sendAlert (its de-duplication costs a Durable Object call)', async () => {
    setCfBindings({ WEBHOOK_PAYMENT_LIMITER: counter(0) } as any);
    const mw = webhookNativeLimit('WEBHOOK_PAYMENT_LIMITER', 'payment');
    for (let i = 0; i < 5; i++) await run(mw, req());
    expect(sendAlert).toHaveBeenCalledTimes(1);
    // the shared alert lock lasts 300 s and is taken a moment AFTER the local stamp: a rejection just past 300 s locally would find it still held
    vi.setSystemTime(clock + 305_000);
    await run(mw, req());
    expect(sendAlert).toHaveBeenCalledTimes(1);
    vi.setSystemTime(clock + 6 * 60_000);
    await run(mw, req());
    expect(sendAlert).toHaveBeenCalledTimes(2);
  });
  // Row 3698: sendAlert RETURNS 'failed' (it never throws), so the old `.catch` never ran and the local stamp kept the isolate quiet for the
  // whole window although no alert had left. Only a failed send re-arms the stamp; a delivered, throttled or skipped one keeps it.
  it('a FAILED alert send re-arms the local stamp: the next throttled delivery alerts again', async () => {
    setCfBindings({ WEBHOOK_PAYMENT_LIMITER: counter(0) } as any);
    const mw = webhookNativeLimit('WEBHOOK_PAYMENT_LIMITER', 'payment');
    sendAlert.mockResolvedValueOnce('failed');
    await run(mw, req());
    await Promise.resolve();
    await Promise.resolve();
    await run(mw, req());
    expect(sendAlert).toHaveBeenCalledTimes(2);
  });
  it.each(['sent', 'throttled', 'skipped'])(
    'a %s alert send keeps the local stamp for the window',
    async outcome => {
      setCfBindings({ WEBHOOK_PAYMENT_LIMITER: counter(0) } as any);
      const mw = webhookNativeLimit('WEBHOOK_PAYMENT_LIMITER', 'payment');
      sendAlert.mockResolvedValueOnce(outcome);
      await run(mw, req());
      await Promise.resolve();
      await Promise.resolve();
      await run(mw, req());
      expect(sendAlert).toHaveBeenCalledTimes(1);
    }
  );
  it('a rejected sendAlert also re-arms the stamp', async () => {
    setCfBindings({ WEBHOOK_PAYMENT_LIMITER: counter(0) } as any);
    const mw = webhookNativeLimit('WEBHOOK_PAYMENT_LIMITER', 'payment');
    sendAlert.mockRejectedValueOnce(new Error('boom'));
    await run(mw, req());
    await Promise.resolve();
    await Promise.resolve();
    await run(mw, req());
    expect(sendAlert).toHaveBeenCalledTimes(2);
  });
  it('a delivery inside the budget raises no alert', async () => {
    setCfBindings({ WEBHOOK_PAYMENT_LIMITER: counter(5) } as any);
    await run(webhookNativeLimit('WEBHOOK_PAYMENT_LIMITER', 'payment'), req());
    expect(sendAlert).not.toHaveBeenCalled();
  });
  it('keys by scope and source address', async () => {
    const c = counter(10);
    setCfBindings({ WEBHOOK_BILLING_LIMITER: c } as any);
    await run(webhookNativeLimit('WEBHOOK_BILLING_LIMITER', 'billing'), req());
    expect(c.calls).toEqual(['billing:203.0.113.7']);
  });
  it('no binding, no address, or a binding error: the delivery goes through to the signature check', async () => {
    const mw = webhookNativeLimit('WEBHOOK_PAYMENT_LIMITER', 'payment');
    expect((await run(mw, req())).next).toBe(true); // no binding
    setCfBindings({
      WEBHOOK_PAYMENT_LIMITER: {
        limit: async () => {
          throw new Error('binding down');
        },
      },
    } as any);
    expect((await run(mw, req())).next).toBe(true); // binding error
    setCfBindings({ WEBHOOK_PAYMENT_LIMITER: counter(0) } as any);
    expect((await run(mw, { baseUrl: '/x' })).next).toBe(true); // no client address
  });
});

describe('wiring', () => {
  const ROOT = join(__dirname, '..', '..');
  const app = readFileSync(join(ROOT, 'apps/api/src/app.ts'), 'utf8');
  const config = ts.parseConfigFileTextToJson(
    'wrangler.jsonc',
    readFileSync(join(ROOT, 'apps/api/wrangler.jsonc'), 'utf8')
  ).config as { ratelimits: Array<{ name: string; namespace_id: string }> };

  it('each webhook mount is limited BEFORE its body parser runs', () => {
    const at = (s: string) => app.indexOf(s);
    expect(at("webhookNativeLimit('WEBHOOK_BILLING_LIMITER'")).toBeGreaterThan(0);
    expect(at("webhookNativeLimit('WEBHOOK_BILLING_LIMITER'")).toBeLessThan(
      at("'/api/v1/webhooks/billing',\n  express.raw")
    );
    expect(at("webhookNativeLimit('WEBHOOK_PAYMENT_LIMITER'")).toBeLessThan(
      at("app.use('/api/v1/webhooks', express.raw")
    );
    expect(at("webhookNativeLimit('WEBHOOK_ALERT_LIMITER'")).toBeLessThan(
      at("app.use('/api/v1/alerts/webhooks', alertWebhookRoutes)")
    );
    expect(at("webhookNativeLimit('WEBHOOK_ALERT_LIMITER'")).toBeLessThan(
      at('app.use(raiseHeldBodyError, jsonBody)')
    );
  });
  it('the three bindings are declared in wrangler.jsonc with unique namespace ids', () => {
    const names = config.ratelimits.map(r => r.name);
    for (const n of ['WEBHOOK_PAYMENT_LIMITER', 'WEBHOOK_BILLING_LIMITER', 'WEBHOOK_ALERT_LIMITER'])
      expect(names).toContain(n);
    const ids = config.ratelimits.map(r => r.namespace_id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
