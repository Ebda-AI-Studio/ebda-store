/**
 * The four figures a mail to the merchant states about their shop (the weekly summary, the trial recap): orders, delivered, cash
 * still with the courier, orders waiting. Each one is read from the SAME function that feeds the screen it names, so a mail can
 * never disagree with the dashboard (no second calculation):
 *  - orders          `AnalyticsService.getDashboardStats` `.totalOrders` (the dashboard's "Orders" figure, same period rules)
 *  - delivered       `AnalyticsService.getOrdersByStatus` (the dashboard's orders-by-status), the `delivered` bucket
 *  - cash with the courier  `codReconciliationService.getReport` `.summary.outstanding` (the COD reconciliation page's total)
 *  - orders waiting  the orders list's own filter (`OrderService.listWhere`, status `pending`), what the "needs action" tile counts
 * A figure that cannot be known is `null`, never 0 (a capped COD report has no total).
 * Must run inside the store's context (`runInStoreCtx`).
 */
import { AnalyticsService } from './analytics.service';
import { codReconciliationService } from './cod-reconciliation.service';
import { OrderService } from './order.service';
import { storeDb } from '../lib/repo-factory';

export interface MerchantNumbers {
  orders: number;
  delivered: number;
  /** In piastres. `null` = unknown (the COD report was capped). */
  cashWithCourier: number | null;
  waiting: number;
}

export async function merchantNumbers(
  storeId: string,
  range: { startDate: Date; endDate: Date }
): Promise<MerchantNumbers> {
  const [stats, byStatus, cod, waiting] = await Promise.all([
    AnalyticsService.getDashboardStats(storeId, range),
    AnalyticsService.getOrdersByStatus(storeId, range),
    codReconciliationService.getReport(storeId, { limit: 1 }),
    storeDb(storeId).then(async db =>
      db.order.count({ where: await OrderService.listWhere(storeId, { status: 'pending' }) })
    ),
  ]);
  return {
    orders: stats.totalOrders,
    delivered: byStatus.find(s => s.status === 'delivered')?.count ?? 0,
    cashWithCourier: cod.summary ? cod.summary.outstanding : null,
    waiting,
  };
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

/** Nothing to say this week: no order came in, none was delivered, none is waiting, and the courier holds no cash. */
export function nothingToReport(n: MerchantNumbers): boolean {
  return n.orders === 0 && n.delivered === 0 && n.waiting === 0 && !n.cashWithCourier;
}
