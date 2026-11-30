/**
 * AUTH-PASSKEY-1: a STAFF member needs an enrolled second factor (TOTP or passkey) to act on a store.
 * Owners and super admins are untouched by this gate.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  d1: false,
  account: { mfaEnabled: false, hasPasskey: false } as {
    mfaEnabled: boolean;
    hasPasskey?: boolean;
  } | null,
}));

vi.mock('@ebda/database', () => ({
  withStore: async (_s: string, fn: any) =>
    fn({
      store: {
        findUnique: async () => ({
          id: 's1',
          ownerId: 'owner',
          name: 'S',
          status: 'active',
          billingSuspendedReason: null,
        }),
      },
      storeStaff: { findUnique: async () => ({ id: 'ss-1' }) },
    }),
  withUser: async () => false,
}));
vi.mock('@api/services/platform/access-d1', () => ({
  onAccessD1: async () => false,
  gateRead: vi.fn(),
}));
vi.mock('@api/middleware/security', () => ({ auditLog: async () => undefined }));
vi.mock('@api/lib/ci/emit', () => ({ sendOnboardingHelpToCi: vi.fn() }));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => ({ ACCOUNTS: {} }) }));
vi.mock('@api/lib/identity-client', () => ({ getAccountState: async () => h.account }));
vi.mock('@api/middleware/auth', () => ({ liveIdentityMemo: () => ({}) }));

const STORE = '11111111-1111-4111-8111-111111111111';
const run = async (role: string, userId = 'staff-1') => {
  const { requireStoreAccess } = await import('@api/middleware/store-access');
  const req: any = {
    params: { storeId: STORE },
    user: { userId, role },
    method: 'POST',
    headers: {},
    baseUrl: '',
    path: '/',
  };
  return await new Promise<unknown>(
    resolve => void requireStoreAccess(req, {} as any, resolve as any)
  );
};

beforeEach(() => void ((h.d1 = false), (h.account = { mfaEnabled: false, hasPasskey: false })));

describe('staff second-factor gate', () => {
  it('refuses a staff member with no factor: 403 MFA_ENROLLMENT_REQUIRED with en+ar text', async () => {
    const e: any = await run('staff');
    expect(e.statusCode).toBe(403);
    expect(e.code).toBe('MFA_ENROLLMENT_REQUIRED');
    expect(e.details.messageEn).toBeTruthy();
    expect(e.details.messageAr).toMatch(/[؀-ۿ]/);
  });
  it('lets staff with TOTP through', async () => {
    h.account = { mfaEnabled: true, hasPasskey: false };
    expect(await run('staff')).toBeUndefined();
  });
  it('lets staff with only a passkey through', async () => {
    h.account = { mfaEnabled: false, hasPasskey: true };
    expect(await run('staff')).toBeUndefined();
  });
  it('fails closed when the account cannot be found', async () => {
    h.account = null;
    expect(((await run('staff')) as any).code).toBe('MFA_ENROLLMENT_REQUIRED');
  });
  it('an older identity deployment (no hasPasskey) still honours TOTP and refuses the rest', async () => {
    h.account = { mfaEnabled: false };
    expect(((await run('staff')) as any).code).toBe('MFA_ENROLLMENT_REQUIRED');
    h.account = { mfaEnabled: true };
    expect(await run('staff')).toBeUndefined();
  });
  it('D1 access path (isStaff from the gate) gets the same gate', async () => {
    h.d1 = true;
    expect(((await run('staff')) as any).code).toBe('MFA_ENROLLMENT_REQUIRED');
    h.account = { mfaEnabled: true, hasPasskey: false };
    expect(await run('staff')).toBeUndefined();
  });
  it('does not touch the owner (store_admin) path', async () => {
    expect(await run('store_admin', 'owner')).toBeUndefined();
  });
  it('checkStoreAccess (mixed-audience routes) applies the same gate', async () => {
    const { checkStoreAccess } = await import('@api/middleware/store-access');
    expect(await checkStoreAccess(STORE, { userId: 's', role: 'staff' })).toMatchObject({
      ok: false,
      status: 403,
      code: 'MFA_ENROLLMENT_REQUIRED',
    });
    h.account = { mfaEnabled: true, hasPasskey: false };
    expect((await checkStoreAccess(STORE, { userId: 's', role: 'staff' })).ok).toBe(true);
  });
});
