import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  dropOrderAlertTag: vi.fn(async () => undefined),
  removeStaffMember: vi.fn(async () => undefined),
  member: { id: 'm1' } as { id: string } | null,
}));
vi.mock('@ebda/database', () => ({ withStore: vi.fn(async () => ({ count: 0 })) }));
vi.mock('../order-alert-tag', () => ({ dropOrderAlertTag: m.dropOrderAlertTag }));
vi.mock('../platform/access-d1', () => ({
  onAccessD1: async () => true,
  inAccessScope: async (_s: string, fn: (tx: unknown) => unknown) =>
    fn({ storeStaff: { findUnique: async () => m.member } }),
  removeStaffMember: m.removeStaffMember,
}));
vi.mock('../../lib/identity-client', () => ({
  getAccountsBrief: async () => [{ id: 'user-1', email: 'a@b.test' }],
}));
vi.mock('../alerts.service', () => ({ sendAlert: vi.fn(async () => 'sent') }));
vi.mock('../../lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../middleware/error-handler', () => ({
  AppError: class extends Error {},
}));

import { removeStaffFromStore } from '../staff-members.service';

beforeEach(() => {
  m.dropOrderAlertTag.mockClear();
  m.member = { id: 'm1' };
});

describe('removing a staff member', () => {
  it('stops that shop alerting them, after the membership is gone', async () => {
    await removeStaffFromStore('store-a', 'user-1');
    expect(m.dropOrderAlertTag).toHaveBeenCalledWith('store-a', 'user-1');
    expect(m.removeStaffMember.mock.invocationCallOrder[0]).toBeLessThan(
      m.dropOrderAlertTag.mock.invocationCallOrder[0]
    );
  });

  it('touches no alerts when there is no such member', async () => {
    m.member = null;
    await expect(removeStaffFromStore('store-a', 'user-1')).rejects.toThrow();
    expect(m.dropOrderAlertTag).not.toHaveBeenCalled();
  });
});
