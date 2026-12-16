/**
 * The figures a mail to the merchant states about their shop (the weekly summary, the trial recap): orders, delivered, orders waiting.
 * The mails do NOT say these equal a dashboard tile (the Orders tile is its own calculation); they are a summary of the window. Each is read
 * from an existing function, with no query of its own:
 *  - orders and delivered  ONE read, `AnalyticsService.getOrdersByStatus` (the dashboard's orders-by-status chart) over the window. `orders` is the
 *    sum of its buckets without the statuses the dashboard does not count as orders (`NON_REVENUE_ORDER_STATUSES`: cancelled, refunded, awaiting
 *    payment confirmation), `delivered` is its `delivered` bucket. Both come from the same window and the same set of orders, so `delivered`
 *    is always a part of `orders` ("12 orders, 7 of them delivered" is true).
 *  - orders waiting  the orders list's own filter (`OrderService.listWhere`, status `pending`), what the "needs action" tile counts
 * There is no "cash with the courier" figure: the dashboard has no such card, and the COD reconciliation total is over every COD shipment
 * ever, not what a courier holds for this merchant this week, so the mails do not state one.
 * Must run inside the store's context (`runInStoreCtx`).
 */
import { AnalyticsService } from './analytics.service';
import { OrderService } from './order.service';
import { storeDb } from '../lib/repo-factory';
import { NON_REVENUE_ORDER_STATUSES } from '../lib/revenue-sql';

interface MerchantNumbers {
  orders: number;
  delivered: number;
  waiting: number;
}

/** orders and delivered from ONE orders-by-status read: the same window, the same population. Pure. */
// pq-allow(unused-export): a test seam, tests/unit/weekly-summary.test.ts pins it with a fixed set of orders
export function ordersAndDelivered(byStatus: Array<{ status: string; count: number }>): {
  orders: number;
  delivered: number;
} {
  const skipped: readonly string[] = NON_REVENUE_ORDER_STATUSES;
  return {
    orders: byStatus.filter(s => !skipped.includes(s.status)).reduce((sum, s) => sum + s.count, 0),
    delivered: byStatus.find(s => s.status === 'delivered')?.count ?? 0,
  };
}

export async function merchantNumbers(
  storeId: string,
  range: { startDate: Date; endDate: Date }
): Promise<MerchantNumbers> {
  const [byStatus, waiting] = await Promise.all([
    AnalyticsService.getOrdersByStatus(storeId, range),
    storeDb(storeId).then(async db =>
      db.order.count({ where: await OrderService.listWhere(storeId, { status: 'pending' }) })
    ),
  ]);
  return { ...ordersAndDelivered(byStatus), waiting };
}

/** The store has had at least one delivered order, ever (the weekly summary starts after it). */
export async function hasDeliveredOrder(storeId: string): Promise<boolean> {
  const db = await storeDb(storeId);
  return (
    (await db.order.count({
      where: await OrderService.listWhere(storeId, { status: 'delivered' }),
    })) > 0
  );
}

/** Nothing to say this week: no order came in, none was delivered, none is waiting. */
export function nothingToReport(n: MerchantNumbers): boolean {
  return n.orders === 0 && n.delivered === 0 && n.waiting === 0;
}
