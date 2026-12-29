/**
 * The reminder is claimed before its mail goes out. A send that fails must give the claim back, or the merchant is
 * recorded as reminded, never hears, and the store is paused without warning.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ claims: [] as string[], send: vi.fn() }));

const NOW = new Date('2027-03-01T08:00:00Z');
const tx = {
  storeSubscription: {
    findUnique: async () => ({
      id: 'sub1',
      storeId: 's1',
      status: 'active',
      planCode: 'growth',
      pendingPlanCode: null,
      billingInterval: 'monthly',
      billingMethod: 'card',
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      currentPeriodEnd: new Date('2027-03-03T08:00:00Z'),
    }),
  },
  billingReminder: {
    createMany: async ({ data }: { data: Array<{ kind: string }> }) => {
      if (h.claims.includes(data[0]!.kind)) return { count: 0 };
      h.claims.push(data[0]!.kind);
      return { count: 1 };
    },
    deleteMany: async ({ where }: { where: { kind: string } }) => {
      h.claims = h.claims.filter(k => k !== where.kind);
      return { count: 1 };
    },
  },
  store: {
    findUnique: async () => ({ name: 'Shop', settings: {}, owner: { email: 'o@example.com' } }),
  },
  plan: { findUnique: async () => ({ nameAr: 'نمو', nameEn: 'Growth', priceMonthly: 100 }) },
};

vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<object>()),
  withStore: async (_id: string, fn: (t: typeof tx) => unknown) => fn(tx),
}));
vi.mock('../../apps/api/src/lib/definer', async importOriginal => ({
  ...(await importOriginal<object>()),
  getEntityStoreId: async () => 's1',
}));
vi.mock('../../apps/api/src/services/billing/account.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  isBillableStoreId: async () => true,
}));
vi.mock('../../apps/api/src/services/billing/charge-amount', () => ({
  chargeFor: async () => ({ totalMinor: 100 }),
  ledgerVat: () => ({ vat: 0 }),
}));
vi.mock('../../apps/api/src/services/socket.service', () => ({
  socketService: { notifyStore: vi.fn() },
}));
vi.mock('../../apps/api/src/services/email.service', () => ({
  EmailService: { sendSubscriptionBillingNotice: h.send },
}));

import { sendDueReminder } from '../../apps/api/src/services/billing/reminders.service';

describe('a payment reminder whose mail fails', () => {
  beforeEach(() => {
    h.claims = [];
    h.send.mockReset();
  });

  it('is not recorded as sent, so the next run sends it', async () => {
    h.send.mockRejectedValueOnce(new Error('queue down'));

    await expect(sendDueReminder('sub1', NOW)).resolves.toEqual({
      sent: false,
      reason: 'mail_failed',
    });
    expect(h.claims).toEqual([]);

    await expect(sendDueReminder('sub1', NOW)).resolves.toMatchObject({ sent: true });
    await expect(sendDueReminder('sub1', NOW)).resolves.toEqual({
      sent: false,
      reason: 'already_sent',
    });
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it('stays claimed when we cannot know whether it went out, so it is never sent twice', async () => {
    h.send.mockRejectedValueOnce(new Error('queue send timed out'));

    await expect(sendDueReminder('sub1', NOW)).resolves.toEqual({
      sent: false,
      reason: 'mail_unknown',
    });
    await expect(sendDueReminder('sub1', NOW)).resolves.toEqual({
      sent: false,
      reason: 'already_sent',
    });
    expect(h.send).toHaveBeenCalledTimes(1);
  });
});
