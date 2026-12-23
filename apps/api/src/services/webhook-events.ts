/**
 * Maps the platform's internal Inngest events onto merchant-facing webhook events.
 * Runs in the ambient tenant. A source event with nothing to say (an order status the merchant
 * cannot subscribe to, a vanished row) maps to [].
 */
import { WEBHOOK_ORDER_STATUSES } from '@ebda/shared';
import { loadOrderParts, loadProductData, type FanoutEvent } from './webhook-payload';

export type SourceEventName =
  | 'order/created'
  | 'order/status-changed'
  | 'order/refunded'
  | 'product.upserted'
  | 'product.deleted'
  | 'webhook/inventory.low';

/**
 * The source row is not (yet) in the state the event announces: the event raced the producer's
 * COMMIT, or the producer rolled back after sending it. The producers of `order/created` (COD and
 * wallet) and `order/status-changed` send from INSIDE the request transaction, so "after commit" is
 * not a property this consumer may assume (review I1). The caller waits and retries a bounded number
 * of times, then drops the event.
 */
function refundIdentity(partial: unknown): string {
  const key = (partial as { refundKey?: unknown } | null | undefined)?.refundKey;
  return typeof key === 'string' && key ? `partial:${key}` : 'full';
}

export class SourceNotReadyError extends Error {
  constructor(what: string) {
    super(`webhook source not ready: ${what}`);
    this.name = 'SourceNotReadyError';
  }
}

export async function buildFanoutEvents(
  storeId: string,
  name: SourceEventName,
  data: Record<string, any>,
  sourceEventId: string
): Promise<FanoutEvent[]> {
  switch (name) {
    case 'order/created': {
      const o = await loadOrderParts(storeId, String(data.orderId));
      if (!o) throw new SourceNotReadyError('order missing');
      const out: FanoutEvent[] = [
        {
          type: 'order.created',
          dedupeKey: `order.created:${o.row.id}`,
          data: o.data,
          customer: o.customer,
        },
      ];
      // Paid at the moment the order is announced (online payment, wallet). COD is paid later and is
      // visible through order.status_changed (Ruling WH-4).
      if (o.row.paymentStatus === 'paid') {
        out.push({
          type: 'order.paid',
          dedupeKey: `order.paid:${o.row.id}`,
          data: o.data,
          customer: o.customer,
        });
      }
      return out;
    }
    case 'order/status-changed': {
      const status = String(data.status);
      if (!(WEBHOOK_ORDER_STATUSES as readonly string[]).includes(status)) return [];
      const o = await loadOrderParts(storeId, String(data.orderId));
      if (!o) throw new SourceNotReadyError('order missing');
      // The row, not the event, is the truth: a rolled-back or superseded status is never announced.
      if (o.row.status !== status) throw new SourceNotReadyError('order status differs from event');
      // When the order entered this status, not only the status: an order shipped, set back to processing and shipped again is
      // two events; a re-send (the stuck sweep) or the same status saved twice is one.
      const entered = o.row.statusEnteredAt ?? data.requestedAt;
      return [
        {
          type: 'order.status_changed',
          dedupeKey: `order.status_changed:${o.row.id}:${status}${entered ? `:${String(entered)}` : ''}`,
          data: { ...o.data, status },
          customer: o.customer,
        },
      ];
    }
    case 'order/refunded': {
      const o = await loadOrderParts(storeId, String(data.orderId));
      if (!o) throw new SourceNotReadyError('order missing');
      return [
        {
          type: 'order.refunded',
          // The refund's own identity, never the source event id: the stuck sweep re-sends
          // `order/refunded` (notify:false) with a new event id, and the merchant must not see a
          // second refund (review I2). A full refund is once per order; a partial carries a refundKey.
          dedupeKey: `order.refunded:${o.row.id}:${refundIdentity(data.partial)}`,
          data: { ...o.data, refund: { partial: !!data.partial } },
          customer: o.customer,
        },
      ];
    }
    case 'product.upserted': {
      const p = await loadProductData(storeId, String(data.productId));
      if (!p) return [];
      const type = data.op === 'create' ? 'product.created' : 'product.updated';
      return [
        {
          type,
          dedupeKey: `${type}:${data.productId}:${sourceEventId}`,
          data: {
            ...p,
            changedFields: Array.isArray(data.changedFields) ? data.changedFields : [],
          },
        },
      ];
    }
    case 'product.deleted':
      return [
        {
          type: 'product.deleted',
          dedupeKey: `product.deleted:${data.productId}:${sourceEventId}`,
          data: { product: { id: String(data.productId) } },
        },
      ];
    case 'webhook/inventory.low': {
      const items = Array.isArray(data.items) ? data.items : [];
      return items.map((i: any) => ({
        type: 'inventory.low',
        // At most one per product per UTC day, however often the scan re-lists it.
        dedupeKey: `inventory.low:${i.productId}:${String(data.day)}`,
        data: {
          product: {
            id: i.productId,
            name: i.name,
            inventory: i.inventory,
            lowStockThreshold: i.lowStockThreshold,
          },
        },
      }));
    }
  }
}

/**
 * One `webhook/inventory.low` event per store with alerted products. The low-stock cron collects
 * these across stores and sends them in ONE step, so the per-store step count of the cron does not
 * grow (Inngest caps steps per run; review M8).
 */
export function buildInventoryLowEvents(
  day: string,
  perStore: Array<{
    storeId: string;
    items: Array<{ productId: string; name: string; inventory: number; lowStockThreshold: number }>;
  }>
) {
  return perStore
    .filter(s => s.items.length > 0)
    .map(s => ({
      name: 'webhook/inventory.low' as const,
      data: {
        storeId: s.storeId,
        day,
        items: s.items.map(p => ({
          productId: p.productId,
          name: p.name,
          inventory: p.inventory,
          lowStockThreshold: p.lowStockThreshold,
        })),
      },
    }));
}
