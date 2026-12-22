/**
 * Ruling ACCOUNT-CLOSE-2: whose suspension is it? Billing's (its owner may ask for the deletion) or ours (we approve first).
 * Anything unclear is ours. Mutation: drop the note read -> "suspended by us on top of a billing pause" reddens.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  note: null as { createdAt: Date } | null,
  create: vi.fn(async (_a: unknown) => ({})),
  fail: false,
}));
vi.mock('@ebda/database', () => ({
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({
      trustRequest: {
        findFirst: async () => {
          if (h.fail) throw new Error('d1 down');
          return h.note;
        },
        create: h.create,
      },
    }),
}));

import { noteAdminSuspension, suspendedByPlatform } from '@api/services/store-suspender';

const PAUSED = new Date('2027-01-10T09:00:00Z');
const store = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  status: 'suspended',
  billingSuspendedReason: 'unpaid' as string | null,
  billingSuspendedAt: PAUSED as Date | null,
  ...over,
});
const noteAt = (iso: string) => {
  h.note = { createdAt: new Date(iso) };
};

beforeEach(() => {
  h.note = null;
  h.fail = false;
  h.create.mockClear();
});

describe('suspendedByPlatform', () => {
  it.each([['unpaid'], ['over_store_limit']])('billing paused it (%s): no', async reason => {
    expect(await suspendedByPlatform(store({ billingSuspendedReason: reason }))).toBe(false);
  });
  it.each([
    ['no reason', { billingSuspendedReason: null, billingSuspendedAt: null }],
    ['a reason we do not know', { billingSuspendedReason: 'something_new' }],
    ['a billing reason without its date', { billingSuspendedAt: null }],
  ])('%s: yes', async (_n, over) => {
    expect(await suspendedByPlatform(store(over))).toBe(true);
  });
  it('suspended by us on top of a billing pause: yes, although the billing reason is still there', async () => {
    noteAt('2027-01-11T09:00:00Z');
    expect(await suspendedByPlatform(store())).toBe(true);
  });
  it('our note of an older, lifted suspension does not count', async () => {
    noteAt('2026-12-01T09:00:00Z');
    expect(await suspendedByPlatform(store())).toBe(false);
  });
  it('an open or closed store: no, whatever is left on it', async () => {
    noteAt('2027-01-11T09:00:00Z');
    for (const status of ['active', 'inactive'])
      expect(await suspendedByPlatform(store({ status }))).toBe(false);
  });
  it('a note that cannot be read throws, it never reads as "billing"', async () => {
    h.fail = true;
    await expect(suspendedByPlatform(store())).rejects.toThrow('d1 down');
  });
});

describe('noteAdminSuspension', () => {
  it('an admin suspends a paused store without a reason: the note is left', async () => {
    await noteAdminSuspension(store());
    expect(h.create).toHaveBeenCalledWith({
      data: { kind: 'suspension', storeId: 's1', message: null },
    });
  });
  it('writes nothing over the reason the admin gave, or on a store that is ours already', async () => {
    noteAt('2027-01-11T09:00:00Z');
    await noteAdminSuspension(store());
    await noteAdminSuspension(store({ billingSuspendedReason: null }));
    expect(h.create).not.toHaveBeenCalled();
  });
});
