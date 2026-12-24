import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  onD1: true,
  staff: [] as Array<{ userId: string; user?: { status: string } }>,
  status: {} as Record<string, string>,
  findMany: vi.fn(),
}));
const tx = {
  store: { findUnique: async () => ({ ownerId: 'owner-1' }) },
  storeStaff: { findMany: m.findMany },
};
vi.mock('../platform/access-d1', () => ({
  onAccessD1: async () => m.onD1,
  inAccessScope: async (_s: string, fn: (t: typeof tx) => unknown) => fn(tx),
  gateRead: async () => ({ store: { ownerId: 'owner-1' }, isStaff: false }),
}));
vi.mock('../../lib/identity-client', () => ({
  getAccountsBrief: async (ids: string[]) =>
    ids.map(id => ({ id, status: m.status[id] ?? 'active' })),
}));

import { orderAlertUserIds } from '../order-alert-audience';

beforeEach(() => {
  m.onD1 = true;
  m.status = {};
  m.findMany.mockReset().mockImplementation(async () => m.staff);
  m.staff = [{ userId: 'staff-1' }];
});

describe('orderAlertUserIds: who may be alerted about a shop order', () => {
  it('is the owner and the staff the shop has now, read for that shop only', async () => {
    await expect(orderAlertUserIds('store-a')).resolves.toEqual(['owner-1', 'staff-1']);
    expect(m.findMany.mock.calls[0][0].where).toEqual({ storeId: 'store-a' });
  });

  it('leaves out a suspended account', async () => {
    m.status = { 'staff-1': 'suspended' };
    await expect(orderAlertUserIds('store-a')).resolves.toEqual(['owner-1']);
  });

  it('leaves out a suspended account before the access cutover too', async () => {
    m.onD1 = false;
    m.staff = [
      { userId: 'staff-1', user: { status: 'suspended' } },
      { userId: 'staff-2', user: { status: 'active' } },
    ];
    await expect(orderAlertUserIds('store-a')).resolves.toEqual(['owner-1', 'staff-2']);
  });
});
