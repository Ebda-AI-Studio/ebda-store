/**
 * P1-1, second layer — the SINK guard in `auth.service.ts`'s `authScope`.
 *
 * The primary fix is the Zod parse on the two unvalidated routes
 * (`tests/unit/auth-email-enumeration-oracle.test.ts`). This file guards the
 * other half: `authScope(email, storeId)` puts `email` at the top level of a
 * Prisma `where`, where Prisma accepts a StringFilter OBJECT. A FUTURE caller
 * that forgets to validate must not be able to reopen the oracle, so the
 * scalar-ness is asserted at the sink itself, not only at the two known edges.
 *
 * `authScope` is module-private, so it is exercised through the two callers
 * that used to be reachable with an unvalidated value.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockUserFindFirst = vi.fn();
const mockFindUserIdByEmail = vi.fn();

vi.mock('@ebda/database', () => ({
  prisma: {
    user: { findFirst: (...a: unknown[]) => mockUserFindFirst(...a) },
    refreshToken: { create: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    store: { findUnique: vi.fn() },
  },
  Prisma: {},
  // the user row is read inside the user's own scope once the definer has named it
  withUser: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ user: { findUnique: (...a: unknown[]) => mockUserFindFirst(...a) } }),
}));

// The email -> user id step is the SECURITY DEFINER lookup (the only place the scope is applied).
vi.mock('@api/lib/definer', () => ({
  findUserIdByEmail: (...a: unknown[]) => mockFindUserIdByEmail(...a),
}));

vi.mock('@api/services/email.service', () => ({
  EmailService: { sendPasswordReset: vi.fn(), sendVerificationEmail: vi.fn() },
}));

vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// login() is the one caller with no guard of its own ahead of the lookup (requestPasswordReset and
// resendVerificationEmail both reject a non-string up front, so on their own they never reach the
// sink). The lockout gate would otherwise trip on the object first, so it is stubbed to let the
// call through to `findUserInScope`, the guard under test.
vi.mock('@api/services/login-gate', () => ({
  loginGate: { lockoutKey: () => 'k', assertNotLocked: async () => undefined },
}));

import { AuthService } from '@api/services/auth.service';

describe('authScope — email must be a scalar, never a Prisma filter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUserFindFirst.mockResolvedValue(null);
    mockFindUserIdByEmail.mockResolvedValue(null);
  });

  it('rejects a filter object in requestPasswordReset before any DB read', async () => {
    await expect(
      AuthService.requestPasswordReset({ not: 'zzz' } as unknown as string, null)
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
    // The sink is the SECURITY DEFINER email lookup: the object must never reach it.
    expect(mockFindUserIdByEmail).not.toHaveBeenCalled();
    expect(mockUserFindFirst).not.toHaveBeenCalled();
  });

  it('rejects a filter object in resendVerificationEmail before any DB read', async () => {
    await expect(
      AuthService.resendVerificationEmail({ startsWith: 'a' } as unknown as string, null)
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
    // The sink is the SECURITY DEFINER email lookup: the object must never reach it.
    expect(mockFindUserIdByEmail).not.toHaveBeenCalled();
    expect(mockUserFindFirst).not.toHaveBeenCalled();
  });

  it('rejects a filter object in login at the lookup itself (no guard ahead of it)', async () => {
    await expect(
      AuthService.login({ not: 'zzz' } as unknown as string, 'pw', undefined, 'store-1')
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
    expect(mockFindUserIdByEmail).not.toHaveBeenCalled();
  });

  it('still passes a plain string straight through to the where clause', async () => {
    await AuthService.requestPasswordReset('real@example.test', 'store-1');
    expect(mockFindUserIdByEmail).toHaveBeenCalledWith(
      'real@example.test',
      'store-1',
      expect.anything()
    );
  });

  it('keeps the admin (storeId null) scope shape unchanged', async () => {
    await AuthService.requestPasswordReset('admin@example.test', null);
    expect(mockFindUserIdByEmail).toHaveBeenCalledWith(
      'admin@example.test',
      null,
      expect.anything()
    );
  });
});
