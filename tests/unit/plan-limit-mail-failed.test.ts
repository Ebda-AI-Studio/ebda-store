/**
 * The month is claimed before the over-limit mail, and the same claim starts the 7 days of grace: a failed mail is
 * tried again on the spot, and the claim is never given back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  sub: {
    ordersOverLimitMonth: null as Date | null,
    ordersOverLimitNotifiedAt: null as Date | null,
  },
}));

const tx = {
  order: { count: async () => 11 },
  store: {
    findUnique: async () => ({ name: 'Shop', settings: {}, owner: { email: 'o@example.com' } }),
  },
  storeSubscription: {
    upsert: async () => ({ ...h.sub }),
    updateMany: async ({ data }: { data: typeof h.sub }) => {
      Object.assign(h.sub, data);
      return { count: 1 };
    },
  },
};

vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<object>()),
  withStore: async (_id: string, fn: (t: typeof tx) => unknown) => fn(tx),
}));
vi.mock('../../apps/api/src/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeRepo: async () => ({ backend: 'postgres' }),
}));
vi.mock('../../apps/api/src/services/plan-entitlements', async importOriginal => ({
  ...(await importOriginal<object>()),
  getEntitlements: async () => ({
    limits: { maxOrdersPerMonth: 10 },
    subscribedPlanCode: 'free',
    planNameAr: 'مجاني',
    planNameEn: 'Free',
  }),
}));
vi.mock('../../apps/api/src/services/socket.service', () => ({
  socketService: { notifyStore: vi.fn() },
}));
vi.mock('../../apps/api/src/services/email.service', () => ({
  EmailService: { sendPlanLimitReached: h.send },
}));

import { noteOrderCreated } from '../../apps/api/src/services/plan-limit.service';

describe('the over-limit mail', () => {
  beforeEach(() => {
    h.sub.ordersOverLimitMonth = null;
    h.sub.ordersOverLimitNotifiedAt = null;
    h.send.mockReset();
  });

  it.each([
    ['fails once', ['queue down'], 2],
    ['times out', ['queue send timed out'], 1],
    ['fails every time', ['queue down', 'queue down', 'queue down'], 3],
  ])('when it %s, keeps the start of grace', async (_name, errors, sends) => {
    for (const message of errors) h.send.mockRejectedValueOnce(new Error(message));

    await expect(noteOrderCreated('s1')).resolves.toEqual({ over: true });
    const started = h.sub.ordersOverLimitNotifiedAt;
    await noteOrderCreated('s1');

    expect(h.send).toHaveBeenCalledTimes(sends);
    expect(started).toBeInstanceOf(Date);
    expect(h.sub.ordersOverLimitNotifiedAt).toBe(started);
  });
});
