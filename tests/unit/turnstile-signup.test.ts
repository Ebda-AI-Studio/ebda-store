/**
 * Cloudflare Turnstile on the merchant signup (fake-store hardening).
 *
 * The control is OFF until the keys exist, so the first job of these tests is to prove that "off" means no network call
 * and no behaviour change. Then: a refused token creates nothing, and an unreachable verifier fails OPEN (the other
 * signup controls still stand).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: { getClient: () => null, isAvailable: () => false },
}));

import { verifyTurnstile, turnstileEnabled } from '../../apps/api/src/lib/turnstile';
import {
  issueSignupFormToken,
  runSignupGate,
} from '../../apps/api/src/services/signup-abuse.service';

const SECRET = 'test-turnstile-secret';
const originalEnv = { ...process.env };

beforeEach(() => {
  delete process.env.TURNSTILE_SECRET_KEY;
});

afterEach(() => {
  process.env = { ...originalEnv };
  vi.unstubAllGlobals();
});

describe('verifyTurnstile', () => {
  it('is off, and makes no request, while TURNSTILE_SECRET_KEY is unset', async () => {
    const fetchImpl = vi.fn();
    expect(turnstileEnabled()).toBe(false);
    expect(
      await verifyTurnstile('anything', { fetchImpl: fetchImpl as unknown as typeof fetch })
    ).toBe('off');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses a missing or empty token once the control is on', async () => {
    process.env.TURNSTILE_SECRET_KEY = SECRET;
    const fetchImpl = vi.fn();
    expect(turnstileEnabled()).toBe(true);
    for (const token of [undefined, '', '   ']) {
      expect(
        await verifyTurnstile(token, { fetchImpl: fetchImpl as unknown as typeof fetch })
      ).toBe('refused');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends the secret, the token and the client ip to siteverify, and accepts success:true', async () => {
    process.env.TURNSTILE_SECRET_KEY = SECRET;
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }));
    expect(
      await verifyTurnstile('token-abc', {
        ip: '203.0.113.9',
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
    ).toBe('ok');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    const body = init.body as URLSearchParams;
    expect(body.get('secret')).toBe(SECRET);
    expect(body.get('response')).toBe('token-abc');
    expect(body.get('remoteip')).toBe('203.0.113.9');
  });

  it('refuses a token Cloudflare rejects', async () => {
    process.env.TURNSTILE_SECRET_KEY = SECRET;
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ success: false }) }));
    expect(await verifyTurnstile('bad', { fetchImpl: fetchImpl as unknown as typeof fetch })).toBe(
      'refused'
    );
  });

  it('fails OPEN when the verifier is unreachable or answers non-OK', async () => {
    process.env.TURNSTILE_SECRET_KEY = SECRET;
    const boom = vi.fn(async () => {
      throw new Error('network down');
    });
    expect(await verifyTurnstile('t', { fetchImpl: boom as unknown as typeof fetch })).toBe(
      'unavailable'
    );
    const notOk = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
    expect(await verifyTurnstile('t', { fetchImpl: notOk as unknown as typeof fetch })).toBe(
      'unavailable'
    );
  });
});

describe('runSignupGate with Turnstile', () => {
  const freshToken = () => issueSignupFormToken(Date.now() - 10_000);

  it('creates nothing when the token is refused (400 TURNSTILE_FAILED)', async () => {
    process.env.TURNSTILE_SECRET_KEY = SECRET;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ success: false }) }))
    );
    const err = await runSignupGate({
      email: 'merchant@example.com',
      honeypot: '',
      formToken: freshToken(),
    }).catch(e => e);
    expect(err).toMatchObject({ statusCode: 400, code: 'TURNSTILE_FAILED' });
  });

  it('lets a solved signup through to the rest of the gate', async () => {
    process.env.TURNSTILE_SECRET_KEY = SECRET;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }))
    );
    const gate = await runSignupGate({
      email: 'merchant@example.com',
      honeypot: '',
      formToken: freshToken(),
      turnstileToken: 'solved',
    });
    expect(gate).toEqual({ allowed: true });
  });

  it('changes nothing when Turnstile is off: no token is required', async () => {
    const gate = await runSignupGate({
      email: 'merchant@example.com',
      honeypot: '',
      formToken: freshToken(),
    });
    expect(gate).toEqual({ allowed: true });
  });
});
