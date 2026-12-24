/**
 * Ruling ACCOUNT-CLOSE-2: whose suspension is it? Billing's (its owner may ask for the deletion) or ours (we approve first).
 * Anything unclear is ours. Mutation: drop the note read -> "suspended by us on top of a billing pause" reddens.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  note: null as { createdAt: Date } | null,
  create: vi.fn(async (_a: unknown) => ({})),
  fail: false,
  row: null as Record<string, unknown> | null,
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({ store: { findUnique: async () => h.row } }),
  storeWritesToDo: async () => true,
  storePatchOnDo: vi.fn(),
  storeUpdate: vi.fn(),
}));
vi.mock('@api/lib/inngest/send-after-commit', () => ({ sendEventAfterCommit: vi.fn() }));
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

import { guardStatusChange } from '@api/services/store-opening';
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
  it('suspended by us first, billed later: yes, although our note is older than the pause', async () => {
    noteAt('2027-01-05T09:00:00Z');
    expect(await suspendedByPlatform(store({ platformSuspendedReason: 'admin' }))).toBe(true);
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

describe('guardStatusChange (every admin writer of a status)', () => {
  it('billing paused it, an admin reopened it, an admin suspends it without a reason: ours, not billing’s', async () => {
    h.create.mockImplementationOnce(async () => {
      noteAt('2027-02-01T09:00:00Z');
      return {};
    });
    h.row = { ...store({ status: 'active' }), settings: {} }; // reopening changed the status only
    expect((await guardStatusChange('s1', 'suspended')).status).toBe('suspended');
    expect(await suspendedByPlatform(store())).toBe(true); // the row after the write
  });
  it('a store without a billing reason needs no note, and reopening writes none', async () => {
    h.row = { ...store({ status: 'active', billingSuspendedReason: null }), settings: {} };
    await guardStatusChange('s1', 'suspended');
    h.row = { ...store(), settings: {} };
    await guardStatusChange('s1', 'active');
    expect(h.create).not.toHaveBeenCalled();
  });
});
