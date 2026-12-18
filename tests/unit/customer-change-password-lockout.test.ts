/**
 * Found-money 3156: the current-password check of a shopper's password change is a password guess. It spends the same
 * per-account lockout budget as sign-in: a wrong guess is counted, the tripping guess answers 429 ACCOUNT_LOCKED, a locked
 * account is refused BEFORE any compare, and a right password clears the counter.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';

const g = vi.hoisted(() => ({
  locked: false,
  failures: 0,
  tripAt: 5,
  successes: 0,
  keys: [] as string[],
}));
vi.mock('../../apps/api/src/services/login-gate', async () => {
  const { AppError } = await import('../../apps/api/src/middleware/error-handler');
  return {
    loginGate: {
      lockoutKey: (email: string, storeId: string | null) => `${storeId}:${email.toLowerCase()}`,
      assertNotLocked: async (key: string) => {
        g.keys.push(key);
        if (g.locked) throw new AppError(429, 'ACCOUNT_LOCKED', 'locked');
      },
      recordFailure: async () => {
        g.failures += 1;
        const locked = g.failures >= g.tripAt;
        if (locked) g.locked = true;
        return { locked, lockoutDurationMs: 900000 };
      },
      recordSuccess: async () => {
        g.successes += 1;
        g.failures = 0;
      },
    },
  };
});

import { CustomerAuthFlows } from '../../apps/api/src/services/customer-auth-flows';

const hash = bcrypt.hashSync('Right-pass-1!', 4);
const calls: string[] = [];
const client = {
  storeId: 's1',
  call: async (op: string) => {
    calls.push(op);
    if (op === 'credentialById') return { id: 'u1', hash };
    return {
      tokenVersion: 1,
      purgedPasskeys: 0,
      user: { id: 'u1', email: 'a@b.c', firstName: 'A', language: 'en' },
    };
  },
} as never;

beforeEach(() => {
  Object.assign(g, { locked: false, failures: 0, tripAt: 5, successes: 0, keys: [] });
  calls.length = 0;
});

describe('shopper password change spends the sign-in lockout budget', () => {
  it('a wrong current password is counted and answers 400 until the budget trips, then 429', async () => {
    g.tripAt = 3;
    const wrong = () =>
      CustomerAuthFlows.changePassword(client, 'u1', 'nope', 'New-pass-1!', 'A@B.c');
    await expect(wrong()).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_PASSWORD' });
    await expect(wrong()).rejects.toMatchObject({ code: 'INVALID_PASSWORD' });
    await expect(wrong()).rejects.toMatchObject({ statusCode: 429, code: 'ACCOUNT_LOCKED' });
    expect(g.failures).toBe(3);
    expect(g.keys[0]).toBe('s1:a@b.c');
  });

  it('a locked account is refused before the credential is read or compared', async () => {
    g.locked = true;
    await expect(
      CustomerAuthFlows.changePassword(client, 'u1', 'Right-pass-1!', 'New-pass-1!', 'a@b.c')
    ).rejects.toMatchObject({ statusCode: 429, code: 'ACCOUNT_LOCKED' });
    expect(calls).toEqual([]);
  });

  it('the right current password clears the counter and the change goes through', async () => {
    g.failures = 2;
    await CustomerAuthFlows.changePassword(client, 'u1', 'Right-pass-1!', 'New-pass-1!', 'a@b.c');
    expect(g.successes).toBe(1);
    expect(g.failures).toBe(0);
    expect(calls).toContain('changePassword');
  });
});
