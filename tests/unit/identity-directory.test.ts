/** The Store's side of the identity Service Binding: stores[] membership and the one-time-code mail. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  sendVerification: vi.fn(async (..._a: unknown[]) => undefined),
  sendReset: vi.fn(async (..._a: unknown[]) => undefined),
  sendLogin: vi.fn(async (..._a: unknown[]) => undefined),
  staffRows: [] as Array<{ storeId: string; store: { deletedAt: Date | null } }>,
  owned: [] as string[],
  liveStores: new Set<string>(),
  lookups: [] as Array<{ id?: string; statuses: string[] }>,
}));
const { sendVerification, sendReset } = h;

vi.mock('@ebda/database', () => ({
  withUser: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ storeStaff: { findMany: async () => h.staffRows } }),
}));
vi.mock('../../apps/api/src/lib/definer', () => ({
  ownedStoreIds: async () => h.owned,
  lookupStore: async (m: { id?: string }, statuses: string[]) => {
    h.lookups.push({ id: m.id, statuses });
    return h.liveStores.has(m.id ?? '') ? { id: m.id, status: 'active' } : null;
  },
}));
vi.mock('../../apps/api/src/services/platform-mailer', () => ({
  sendMerchantVerificationEmail: h.sendVerification,
  sendMerchantPasswordResetEmail: h.sendReset,
  sendLoginCodeEmail: h.sendLogin,
}));
vi.mock('../../apps/api/src/config', () => ({ config: { adminUrl: 'https://store.ebda.app' } }));

import {
  sendCodeMail,
  storeActive,
  storeLive,
  storesForUser,
} from '../../apps/api/src/lib/identity-directory';

const U = '3f2b6c1e-9d4a-4c1e-8b7a-0a1b2c3d4e5f';

beforeEach(() => {
  sendVerification.mockClear();
  sendReset.mockClear();
  h.sendLogin.mockClear();
  h.staffRows = [];
  h.owned = [];
});

describe('storesForUser', () => {
  it('lists owned stores as owner and staff memberships as staff, without duplicates or deleted stores', async () => {
    h.owned = ['s1', 's2'];
    h.staffRows = [
      { storeId: 's2', store: { deletedAt: null } }, // also owner: listed once, as owner
      { storeId: 's3', store: { deletedAt: null } },
      { storeId: 's4', store: { deletedAt: new Date() } }, // deleted store: not listed
    ];
    expect(await storesForUser(U)).toEqual([
      { id: 's1', role: 'owner' },
      { id: 's2', role: 'owner' },
      { id: 's3', role: 'staff' },
    ]);
  });

  it('refuses a non-UUID user id before touching the database', async () => {
    await expect(storesForUser("x'; drop table users;--")).rejects.toThrow(/UUID/);
  });
});

describe('sendCodeMail', () => {
  const base = {
    to: 'a+b@example.com',
    code: '123456',
    language: 'ar' as const,
    firstName: 'Nora',
    ttlMinutes: 10,
  };

  it('carries the code and the url-encoded address in the admin verify link', async () => {
    await sendCodeMail({ ...base, kind: 'email_verify' });
    expect(sendVerification).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'a+b@example.com',
        verificationUrl:
          'https://store.ebda.app/verify-email?email=a%2Bb%40example.com#code=123456',
      }),
      'ar',
      true
    );
  });

  it('says minutes, not hours, for a verify code under an hour (the copy must match the 10 minute TTL)', async () => {
    await sendCodeMail({ ...base, kind: 'email_verify' });
    expect(sendVerification.mock.calls[0][0]).toMatchObject({ expiresInMinutes: 10 });
  });

  it('a sign-in code goes out as the sign-in template (the code in the body), never as a reset link', async () => {
    await sendCodeMail({ ...base, kind: 'login_code', ttlMinutes: 10 });
    expect(h.sendLogin).toHaveBeenCalledWith(
      { email: 'a+b@example.com', name: 'Nora', code: '123456', expiresInMinutes: 10 },
      'ar'
    );
    expect(sendReset).not.toHaveBeenCalled();
    expect(sendVerification).not.toHaveBeenCalled();
  });

  it('an UNKNOWN kind throws and sends nothing (it never defaults to a reset link)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(sendCodeMail({ ...base, kind: 'future_kind' as never })).rejects.toThrow(
      /unknown kind/
    );
    spy.mockRestore();
    expect(sendReset).not.toHaveBeenCalled();
    expect(sendVerification).not.toHaveBeenCalled();
    expect(h.sendLogin).not.toHaveBeenCalled();
  });

  it('uses the reset template and the 15 minute ttl for a password reset', async () => {
    await sendCodeMail({ ...base, kind: 'password_reset', ttlMinutes: 15 });
    expect(sendReset).toHaveBeenCalledWith(
      expect.objectContaining({
        resetUrl: 'https://store.ebda.app/reset-password?email=a%2Bb%40example.com#code=123456',
        expiresInMinutes: 15,
      }),
      'ar',
      true
    );
  });

  it('refuses anything but a 6 digit code (no free text into a mail link)', async () => {
    await expect(sendCodeMail({ ...base, kind: 'email_verify', code: '12345a' })).rejects.toThrow();
    expect(sendVerification).not.toHaveBeenCalled();
  });
});

describe('storeLive (identity v1.3: integrator clients of a deleted store are refused)', () => {
  const S = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
  it('is true for a live store of any status and false for a missing or soft-deleted one', async () => {
    h.liveStores = new Set([S]);
    expect(await storeLive(S)).toBe(true);
    expect(h.lookups.at(-1)?.statuses).toEqual(['active', 'inactive', 'suspended']);
    h.liveStores = new Set();
    expect(await storeLive(S)).toBe(false);
  });
  it('rejects a malformed id without touching the database', async () => {
    h.lookups = [];
    expect(await storeLive('not-a-uuid')).toBe(false);
    expect(h.lookups).toEqual([]);
  });
});

describe('storeActive (integrator clients stop on suspension, not on inactivity)', () => {
  const S = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
  it('asks only for active and inactive stores', async () => {
    h.liveStores = new Set([S]);
    expect(await storeActive(S)).toBe(true);
    expect(h.lookups.at(-1)?.statuses).toEqual(['active', 'inactive']);
    h.liveStores = new Set();
    expect(await storeActive(S)).toBe(false);
    h.lookups = [];
    expect(await storeActive('nope')).toBe(false);
    expect(h.lookups).toEqual([]);
  });
});
