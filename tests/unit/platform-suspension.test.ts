/**
 * ACCOUNT-CLOSE-2: who suspended the store decides whether its owner may delete it. A super admin can suspend a store that is
 * ALREADY suspended over billing, and the row then keeps its billing reason: the suspension note is what tells the two apart.
 * Mutation: answer from `billingSuspendedReason` alone -> the "on top of a billing suspension" test reddens.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ store: vi.fn(), note: vi.fn() }));
vi.mock('@ebda/database', () => ({
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ store: { findUnique: h.store }, trustRequest: { findFirst: h.note } }),
}));

import { suspendedByPlatform } from '@api/services/platform-suspension';

const AT = new Date('2027-01-05T09:00:00.000Z');
const row = (status: string, reason: string | null = null, at: Date | null = null) =>
  h.store.mockResolvedValue({ status, billingSuspendedReason: reason, billingSuspendedAt: at });

beforeEach(() => {
  h.store.mockReset();
  h.note.mockReset().mockResolvedValue(null);
});

describe('suspendedByPlatform', () => {
  it('a suspension without a billing reason is the platform’s', async () => {
    row('suspended');
    expect(await suspendedByPlatform('s1')).toBe(true);
  });
  it('a billing suspension is not', async () => {
    row('suspended', 'unpaid', AT);
    expect(await suspendedByPlatform('s1')).toBe(false);
  });
  it('a platform suspension on top of a billing suspension is, and only a note of THIS episode counts', async () => {
    row('suspended', 'unpaid', AT);
    h.note.mockResolvedValue({ id: 'n1' });
    expect(await suspendedByPlatform('s1')).toBe(true);
    expect(h.note.mock.calls[0][0].where).toEqual({
      storeId: 's1',
      kind: 'suspension',
      createdAt: { gte: AT },
    });
  });
  it.each(['active', 'inactive'])('a store that is %s is not suspended', async status => {
    row(status);
    expect(await suspendedByPlatform('s1')).toBe(false);
  });
});
