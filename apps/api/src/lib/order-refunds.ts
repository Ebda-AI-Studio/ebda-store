/**
 * Refunded piastres per order, for code that pages Prisma-shaped rows (rollups, recovered-cart revenue) instead of running
 * the SQL fragment in lib/revenue-sql.ts. Same rule as `orderRefundedMinorSql`: GREATEST(sum of the order's COMPLETED non-exchange
 * returns' refund_amount, sum of its payments.refunded_amount) - one refund is recorded on both, so they are never added.
 * Works on Postgres and on a StoreDO store (`db` is `storeDb(storeId)`).
 */
import { storeDb } from './repo-factory';
import {
  latestPaymentIsOnline,
  NON_REVENUE_ORDER_STATUSES,
  NON_REVENUE_PAYMENT_STATUSES,
  netOrderRevenueMinor,
} from './revenue-sql';

import { refundedTotal, WALLET_REFUND_TYPES } from '../services/order-refunded-total';

type StoreDbClient = Awaited<ReturnType<typeof storeDb>>;

export async function refundedMinorByOrder(
  db: StoreDbClient,
  storeId: string,
  orderIds: string[]
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (orderIds.length === 0) return out;
  // chunked: a store's order book can be thousands of ids (the customers page scans up to its cap)
  for (let i = 0; i < orderIds.length; i += 500) {
    const ids = orderIds.slice(i, i + 500);
    const [retRows, payRows] = await Promise.all([
      db.return.groupBy({
        by: ['orderId'],
        where: { storeId, orderId: { in: ids }, status: 'completed', type: { not: 'exchange' } },
        _sum: { refundAmount: true },
      }),
      db.payment.groupBy({
        by: ['orderId'],
        where: { orderId: { in: ids } }, // payments carry no store_id: the ids are already this store's orders
        _sum: { refundedAmount: true },
      }),
    ]);
    for (const r of retRows) out.set(r.orderId, r._sum?.refundAmount ?? 0);
    for (const p of payRows)
      out.set(p.orderId, Math.max(out.get(p.orderId) ?? 0, p._sum?.refundedAmount ?? 0));
  }
  return out;
}

/**
 * Refunded piastres per order by the SAME rule as the admin payment card (`refundedTotal`, order.service getById): payment refunds + merchant partial
 * refunds that are not on a payment row + completed non-gateway, non-exchange returns, each counted once. `refundedMinorByOrder` above takes the larger of
 * returns and payments per order, which undercounts an order refunded through more than one channel; anything that must agree with the order page
 * (the assistant's orders summary) uses this. Three batched reads per 500 orders, never one per order. Not capped at the order total: the caller caps.
 */
export async function refundedTotalByOrder(
  db: StoreDbClient,
  storeId: string,
  orderIds: string[]
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < orderIds.length; i += 500) {
    const ids = orderIds.slice(i, i + 500);
    const [pays, events, returns, wallet] = await Promise.all([
      db.payment.findMany({
        where: { orderId: { in: ids } }, // payments carry no store_id: the ids are already this store's orders
        select: { orderId: true, refundedAmount: true, metadata: true },
      }),
      db.orderEvent.findMany({
        where: {
          storeId,
          orderId: { in: ids },
          toStatus: { in: ['partial_refund_recorded', 'partial_return_restored'] },
        },
        select: { orderId: true, metadata: true },
      }),
      db.return.findMany({
        where: { storeId, orderId: { in: ids }, status: 'completed', type: { not: 'exchange' } },
        select: { id: true, orderId: true, refundMethod: true, refundAmount: true, type: true },
      }),
      db.walletTransaction.findMany({
        where: { storeId, orderId: { in: ids }, type: { in: [...WALLET_REFUND_TYPES] } },
        select: { orderId: true, amount: true, returnId: true, type: true, idempotencyKey: true },
      }),
    ]);
    const group = <T extends { orderId: string }>(rows: T[]) => {
      const m = new Map<string, T[]>();
      for (const r of rows) m.set(r.orderId, [...(m.get(r.orderId) ?? []), r]);
      return m;
    };
    const p = group(pays);
    const e = group(events);
    const r = group(returns);
    const w = group(wallet as Array<(typeof wallet)[number] & { orderId: string }>);
    for (const id of ids) {
      const total = refundedTotal(
        p.get(id) ?? [],
        e.get(id) ?? [],
        r.get(id) ?? [],
        w.get(id) ?? []
      );
      if (total > 0) out.set(id, total);
    }
  }
  return out;
}

/**
 * Top spenders by NET sales (REVENUE-DEF-1) through the store's own backend (`storeDb`: its Durable Object, or Postgres), never raw
 * SQL on `public.orders`: Postgres is not reachable from the Worker for a Durable Object store. Pages the revenue-population orders
 * by keyset, nets each of its refunds and sums per customer. Same row shape the old `order.groupBy` returned.
 */
export async function topCustomersNet(
  db: StoreDbClient,
  storeId: string,
  limit = 10,
  pageSize = 1000
): Promise<Array<{ customerId: string | null; _sum: { total: number }; _count: number }>> {
  const byCustomer = new Map<string | null, { total: number; count: number }>();
  let cursor: string | undefined;
  for (;;) {
    const page = await db.order.findMany({
      where: {
        storeId,
        deletedAt: null,
        status: { notIn: [...NON_REVENUE_ORDER_STATUSES] },
        paymentStatus: { notIn: [...NON_REVENUE_PAYMENT_STATUSES] },
      },
      select: {
        id: true,
        customerId: true,
        total: true,
        status: true,
        paymentStatus: true,
        payments: { select: { id: true, provider: true, createdAt: true } },
      },
      orderBy: { id: 'asc' },
      take: pageSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) break;
    const refunded = await refundedMinorByOrder(
      db,
      storeId,
      page.map(o => o.id)
    );
    for (const o of page) {
      const net = netOrderRevenueMinor({
        total: o.total,
        status: o.status,
        paymentStatus: o.paymentStatus,
        refundedMinor: refunded.get(o.id) ?? 0,
        hasOnlinePayment: latestPaymentIsOnline(o.payments ?? []),
      });
      // an unpaid abandoned checkout nets to 0 and is not an order of the customer's either
      if (o.paymentStatus === 'unpaid' && net === 0 && o.total > 0) continue;
      const cur = byCustomer.get(o.customerId ?? null) ?? { total: 0, count: 0 };
      cur.total += net;
      cur.count += 1;
      byCustomer.set(o.customerId ?? null, cur);
    }
    if (page.length < pageSize) break;
    cursor = page[page.length - 1]!.id;
  }
  return [...byCustomer.entries()]
    .map(([customerId, v]) => ({ customerId, _sum: { total: v.total }, _count: v.count }))
    .sort((a, b) => b._sum.total - a._sum.total)
    .slice(0, limit);
}

/**
 * Orders that came back IN FULL, for a label only (row 4240): every unit is on a completed return or refund AND the money given
 * back reaches the total. The same rule as the order page's `nothingLeftToRefund`. An exchanged unit never came back, and a
 * delivery fee that was kept leaves money, so neither counts. Money is read only for orders whose units are all back.
 */
export async function returnedInFullIds(
  storeId: string,
  orders: ReadonlyArray<{
    id: string;
    total: number;
    status: string;
    paymentStatus: string;
    items?: ReadonlyArray<{ id: string; quantity: number }> | null;
  }>
): Promise<Set<string>> {
  // money that was never taken cannot have been given back: the order page reads refunds for these payment states only
  const open = orders.filter(
    o =>
      o.status !== 'refunded' &&
      o.status !== 'cancelled' &&
      ['paid', 'refunded', 'disputed'].includes(o.paymentStatus) &&
      (o.items?.length ?? 0) > 0
  );
  if (open.length === 0) return new Set();
  const db = await storeDb(storeId);
  const rows = (await db.return.findMany({
    where: {
      storeId,
      orderId: { in: open.map(o => o.id) }, // one page of the order list, never the whole store
      status: 'completed',
      type: { in: ['return', 'refund'] },
    },
    select: { orderId: true, items: { select: { orderItemId: true, quantity: true } } },
  })) as Array<{
    orderId: string;
    items?: Array<{ orderItemId: string; quantity: number }> | null;
  }>;
  const back = new Map<string, number>();
  for (const i of rows.flatMap(r => r.items ?? []))
    back.set(i.orderItemId, (back.get(i.orderItemId) ?? 0) + Number(i.quantity));
  const unitsBack = open.filter(o =>
    (o.items ?? []).every(i => (back.get(i.id) ?? 0) >= Number(i.quantity))
  );
  if (unitsBack.length === 0) return new Set();
  const given = await refundedTotalByOrder(
    db,
    storeId,
    unitsBack.map(o => o.id)
  );
  return new Set(unitsBack.filter(o => (given.get(o.id) ?? 0) >= o.total).map(o => o.id));
}
