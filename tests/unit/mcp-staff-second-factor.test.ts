/** AUTH-PASSKEY-1: the MCP membership check applies the same staff second-factor gate as requireStoreAccess (Postgres and D1 paths). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  d1: false,
  account: { mfaEnabled: false, hasPasskey: false } as {
    mfaEnabled: boolean;
    hasPasskey?: boolean;
  } | null,
  outage: false,
}));

vi.mock('@ebda/database', () => ({
  withStore: async (_s: string, fn: any) =>
    fn({
      store: { findUnique: async () => ({ ownerId: 'owner' }) },
      storeStaff: { findUnique: async () => ({ id: 'ss-1' }) },
    }),
  withUser: async () => false,
}));
vi.mock('@api/services/platform/access-d1', () => ({
  onAccessD1: async () => h.d1,
  gateRead: async () => ({ store: { ownerId: 'owner' }, isStaff: true }),
}));
vi.mock('@api/lib/definer', () => ({ getUserState: vi.fn() }));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => ({ ACCOUNTS: {} }) }));
vi.mock('@api/lib/identity-client', () => ({
  getAccountState: async () => {
    if (h.outage) {
      const { AppError } = await import('@api/middleware/error-handler');
      throw new AppError(503, 'IDENTITY_UNAVAILABLE', 'Sign-in service unavailable, try again');
    }
    return h.account;
  },
}));
vi.mock('@api/middleware/auth', () => ({ liveIdentityMemo: () => ({}) }));

beforeEach(() => {
  h.d1 = false;
  h.outage = false;
  h.account = { mfaEnabled: false, hasPasskey: false };
});

describe.each([false, true])('isStoreMember (D1=%s)', d1 => {
  it('refuses staff with no factor, admits with TOTP or passkey, never touches the owner', async () => {
    h.d1 = d1;
    const { isStoreMember } = await import('@api/mcp/merchant-auth');
    expect(await isStoreMember('s1', 'u', 'staff')).toBe(false);
    h.account = { mfaEnabled: true };
    expect(await isStoreMember('s1', 'u', 'staff')).toBe(true);
    h.account = { mfaEnabled: false, hasPasskey: true };
    expect(await isStoreMember('s1', 'u', 'staff')).toBe(true);
    h.account = null;
    expect(await isStoreMember('s1', 'u', 'staff')).toBe(false);
    expect(await isStoreMember('s1', 'owner', 'store_admin')).toBe(true);
  });
});

describe('MFA-SCOPE-1: unenrolled staff is a silent not-a-member, an identity outage is a 503 (never a 404)', () => {
  it.each([false, true])(
    'isStoreMember (D1=%s): outage rejects with 503 IDENTITY_UNAVAILABLE',
    async d1 => {
      h.d1 = d1;
      h.outage = true;
      const { isStoreMember } = await import('@api/mcp/merchant-auth');
      await expect(isStoreMember('s1', 'u', 'staff')).rejects.toMatchObject({
        statusCode: 503,
        code: 'IDENTITY_UNAVAILABLE',
      });
      // the owner path never reads the identity service for the gate, so an outage does not touch it
      expect(await isStoreMember('s1', 'owner', 'store_admin')).toBe(true);
    }
  );
});
