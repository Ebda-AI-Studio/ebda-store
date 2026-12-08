/**
 * Orders whose money has not reached the shop yet: cash still to be collected and InstaPay transfers the shop has not confirmed.
 * ONE definition for the dashboard figure and for the order list behind it, so the two always show the same orders.
 */
import type { Prisma } from '@ebda/database';
import type { storeDb } from './repo-factory';
import { refundedTotalByOrder } from './order-refunds';
import { COD_PAYMENT_PROVIDERS } from './revenue-sql';

/**
 * Not cancelled, not refunded, not paid. An order without a payment row (a phone order) counts; an order that only has an open
 * online payment does not: that is a checkout somebody left, nobody owes that money.
 */
export const waitingForPaymentWhere = (): Prisma.OrderWhereInput => ({
  paymentStatus: 'unpaid',
  status: { notIn: ['cancelled', 'refunded'] },
  OR: [
    { payments: { none: {} } },
    { payments: { some: { provider: { in: [...COD_PAYMENT_PROVIDERS, 'instapay'] } } } },
  ],
});

/**
 * How many such orders the window holds and what is STILL owed on them, in piasters: the order total without the part paid from
 * the customer's wallet and without what was already given back (the refund rule of the order page), never below 0 per order.
 */
export async function waitingForPayment(
  db: Awaited<ReturnType<typeof storeDb>>,
  storeId: string,
  window: { from: Date; to: Date },
  pageSize = 1000
): Promise<{ orders: number; amount: number }> {
  const sum = { orders: 0, amount: 0 };
  let cursor: string | undefined;
  for (;;) {
    const page = await db.order.findMany({
      where: {
        storeId,
        deletedAt: null,
        createdAt: { gte: window.from, lte: window.to },
        AND: [waitingForPaymentWhere()],
      },
      select: { id: true, total: true, walletAmount: true },
      orderBy: { id: 'asc' },
      take: pageSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const refunded = await refundedTotalByOrder(
      db,
      storeId,
      page.map(o => o.id)
    );
    for (const o of page) {
      sum.orders += 1;
      sum.amount += Math.max(0, o.total - (o.walletAmount ?? 0) - (refunded.get(o.id) ?? 0));
    }
    if (page.length < pageSize) return sum;
    cursor = page[page.length - 1]!.id;
  }
}
