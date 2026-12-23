// D1-SCOPE-1 (D09-033): the super-admin operator reads OTHER users' platform rows from D1 (acceptance records, the notice
// fan-out). `asOperator` must carry the platform-operator hatch, or the D1 tenant scope refuses the call (a 500) or silently
// narrows it to the operator's own rows (a notice send that mails nobody).
import { describe, it, expect, vi } from 'vitest';
import { ambientScope, scopeForD1 } from '@ebda/database';
import { asOperator, withPlatformUser } from '@api/lib/platform-scope';

vi.mock('@api/lib/platform-hub', () => ({ hubOnD1: async () => true }));
vi.mock('@api/lib/identity-client', () => ({
  getAccountState: async (id: string) => ({
    id,
    role: id === OPERATOR ? 'super_admin' : 'store_admin',
    status: 'active',
  }),
}));

const OPERATOR = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const readOther = () =>
  scopeForD1('LegalAcceptance', 'findMany', { where: { userId: OTHER } }, ambientScope()).args;
const readAll = () => scopeForD1('LegalNoticeDelivery', 'findMany', {}, ambientScope()).args;

describe('the operator scope on D1', () => {
  it("reads another user's rows and an unfiltered list, neither refused nor narrowed", async () => {
    await asOperator(OPERATOR, async () => {
      expect(readOther()).toEqual({ where: { userId: OTHER } });
      expect(readAll()).toEqual({});
    });
    expect(ambientScope().hatch).toBeUndefined();
  });

  it('a plain user scope stays narrowed to its own rows', async () => {
    await withPlatformUser(OPERATOR, async () => {
      expect(readOther).toThrow(/another user/);
      expect(readAll()).toEqual({ where: { userId: OPERATOR } });
    });
  });

  it('a user who is not a super_admin never gets the hatch', async () => {
    const fn = vi.fn(async () => undefined);
    await expect(asOperator(OTHER, fn)).rejects.toThrow(/not an active super_admin/);
    expect(fn).not.toHaveBeenCalled();
  });
});
