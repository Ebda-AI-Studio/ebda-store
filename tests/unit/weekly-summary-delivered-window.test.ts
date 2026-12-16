/**
 * The weekly mail states two independent facts: orders PLACED in the 7-day window (created time) and orders DELIVERED in it (delivered
 * time). An order placed in week 1 and delivered in week 2 is a week-2 delivery; it is never lost between the two windows.
 */
import { describe, expect, it, vi } from 'vitest';

interface FakeOrder {
  id: string;
  status: string;
  createdAt: Date;
  deliveredAt: Date | null;
}

const h = vi.hoisted(() => ({ orders: [] as FakeOrder[] }));

// the fake store client applies the where the service sends, the way the real one would
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async () => ({
    order: {
      count: async ({ where }: { where: Record<string, any> }) =>
        h.orders.filter(o => {
          if (where.status && o.status !== where.status) return false;
          const d = where.deliveredAt;
          if (d) {
            if (!o.deliveredAt) return false;
            if (d.gte && o.deliveredAt < d.gte) return false;
            if (d.lte && o.deliveredAt > d.lte) return false;
          }
          return true;
        }).length,
    },
  }),
}));
vi.mock('../../apps/api/src/services/order.service', () => ({
  OrderService: { listWhere: async (_s: string, f: { status: string }) => ({ status: f.status }) },
}));
vi.mock('../../apps/api/src/services/analytics.service', () => ({
  AnalyticsService: {
    // orders-by-status over the CREATED window, as the dashboard does
    getOrdersByStatus: async (_s: string, r: { startDate: Date; endDate: Date }) => {
      const inWindow = h.orders.filter(o => o.createdAt >= r.startDate && o.createdAt <= r.endDate);
      const by = new Map<string, number>();
      for (const o of inWindow) by.set(o.status, (by.get(o.status) ?? 0) + 1);
      return [...by].map(([status, count]) => ({ status, count, percentage: 0 }));
    },
  },
}));

import { merchantNumbers, nothingToReport } from '@api/services/merchant-summary-numbers';

const D = (iso: string) => new Date(`${iso}T12:00:00Z`);
const week1 = { startDate: D('2026-12-01'), endDate: D('2026-12-07') };
const week2 = { startDate: D('2026-12-08'), endDate: D('2026-12-14') };

describe('weekly mail: placed and delivered are independent facts', () => {
  it('an order placed in week 1 and delivered in week 2 is delivered in week 2, and not in week 1', async () => {
    h.orders = [
      { id: 'a', status: 'delivered', createdAt: D('2026-12-05'), deliveredAt: D('2026-12-09') },
    ];
    const w1 = await merchantNumbers('s1', week1);
    const w2 = await merchantNumbers('s1', week2);
    expect(w1.orders).toBe(1); // placed in week 1
    expect(w1.deliveredInWindow).toBe(0); // not delivered yet in week 1
    expect(w2.orders).toBe(0); // not placed in week 2
    expect(w2.deliveredInWindow).toBe(1); // delivered in week 2: counted, although it was placed earlier
    expect(nothingToReport(w2)).toBe(false); // a week with only a delivery is still worth a mail
  });

  it('placed and delivered in the same week count in both facts; a pending order counts only as placed', async () => {
    h.orders = [
      { id: 'a', status: 'delivered', createdAt: D('2026-12-09'), deliveredAt: D('2026-12-11') },
      { id: 'b', status: 'pending', createdAt: D('2026-12-10'), deliveredAt: null },
      { id: 'c', status: 'delivered', createdAt: D('2026-11-20'), deliveredAt: D('2026-12-12') },
      { id: 'd', status: 'delivered', createdAt: D('2026-11-20'), deliveredAt: D('2026-12-02') }, // delivered before week 2
    ];
    const n = await merchantNumbers('s1', week2);
    expect(n.orders).toBe(2); // a and b were placed in week 2
    expect(n.deliveredInWindow).toBe(2); // a and c were delivered in week 2
    expect(n.delivered).toBe(1); // trial-style subset: of the 2 placed in the window, 1 is delivered
  });
});
