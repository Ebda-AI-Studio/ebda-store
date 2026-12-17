/**
 * The no-store account (a merchant) is mailed by the identity service, never by `sendVerificationEmail`. The two API checks that
 * keep it that way are run for real here (the order checks in owner-verify-mail-link.test.ts read the source): a refused call
 * leaves no verification token behind, and a resend for such an account gets the same generic answer as an unknown address
 * without any token work.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  user: null as null | Record<string, unknown>,
  tokenFindFirst: vi.fn(async () => null),
  tokenCreate: vi.fn(),
  tokenDeleteMany: vi.fn(),
  send: vi.fn(),
}));

vi.mock('@ebda/database', () => ({
  prisma: {},
  Prisma: {},
  currentStoreId: vi.fn(),
  hasTenantContext: vi.fn(() => false),
  runInTenantContext: vi.fn(),
  withStore: vi.fn(),
  withUser: vi.fn(async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({
      user: { findUnique: async () => h.user },
      store: { findFirst: async () => null },
      verificationToken: {
        findFirst: h.tokenFindFirst,
        create: h.tokenCreate,
        deleteMany: h.tokenDeleteMany,
      },
    })
  ),
}));
vi.mock('@api/lib/definer', () => ({
  findUserIdByEmail: async () => (h.user ? (h.user.id as string) : null),
  deleteUserAddresses: vi.fn(),
  deleteUserPasskeys: vi.fn(),
  deleteUserTokens: vi.fn(),
  getUserState: vi.fn(),
  purgeRefreshTokens: vi.fn(),
  refreshTokenUser: vi.fn(),
  revokeUserSessionsRow: vi.fn(),
  verificationTokenUser: vi.fn(),
}));
vi.mock('@api/lib/postgres-present', () => ({ postgresRemovedOnThisWorker: () => false }));
vi.mock('@api/lib/identity-client', () => ({
  forgotIdentityPassword: vi.fn(),
  revokeIdentityIfManaged: vi.fn(),
}));
vi.mock('@api/cf/bindings', () => ({ cfWaitUntil: vi.fn() }));
vi.mock('@api/services/platform-mailer', () => ({
  sendMerchantPasswordResetEmail: vi.fn(),
  sendMerchantVerificationEmail: h.send,
}));
vi.mock('@api/services/email.service', () => ({
  EmailService: { sendEmailVerification: h.send, sendPasswordReset: vi.fn() },
}));
vi.mock('@api/services/redis.service', () => ({ redis: {} }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: vi.fn() } }));

const { AuthService, GENERIC_RESEND_VERIFICATION_RESULT } =
  await import('@api/services/auth.service');

beforeEach(() => {
  vi.clearAllMocks();
  h.user = null;
});

describe('a no-store account is never mailed a token link from the API', () => {
  it('sendVerificationEmail refuses before it deletes or writes a token, and sends nothing', async () => {
    await expect(
      AuthService.sendVerificationEmail('u1', 'm@example.com', 'M', null)
    ).rejects.toMatchObject({ statusCode: 500 });
    expect(h.tokenDeleteMany).not.toHaveBeenCalled();
    expect(h.tokenCreate).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it('resend for an unverified no-store account answers like an unknown address, with no token work', async () => {
    h.user = {
      id: 'u1',
      email: 'm@example.com',
      firstName: 'M',
      lastName: 'X',
      storeId: null,
      emailVerified: false,
      language: 'en',
    };
    const known = await AuthService.resendVerificationEmail('m@example.com', null);
    h.user = null;
    const unknown = await AuthService.resendVerificationEmail('nobody@example.com', null);
    expect(known).toEqual(GENERIC_RESEND_VERIFICATION_RESULT);
    expect(known).toEqual(unknown);
    expect(h.tokenFindFirst).not.toHaveBeenCalled();
    expect(h.tokenCreate).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe('the control: an account WITH a store is mailed through the mailer the assertions watch', () => {
  it('sendVerificationEmail for a store writes a token and calls EmailService.sendEmailVerification once', async () => {
    await AuthService.sendVerificationEmail('u1', 'm@example.com', 'M', 'store-1');
    expect(h.tokenCreate).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledTimes(1); // red if the mock below has a method name the service never calls
  });
});
