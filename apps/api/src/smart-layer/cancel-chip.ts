/**
 * The order-specific cancel chip (register row 3673, part 2). The `order.cancel` screen lives at `/stores/[id]/orders/[orderId]`: a chip for it
 * only makes sense for ONE resolved order that can really be cancelled. Everything here is read-only: it reads the order through the same
 * tenant-scoped service the cancel tool reads with (`OrderService.getById(storeId, id)`: another store's id is "not found"), applies the cancel
 * tool's own two checks (a paid or disputed order goes through refund or returns; the order state machine must allow `cancelled`), and never
 * writes. The cancel tool itself (tools/orders.tools.ts) is unchanged.
 */
import type { Segment } from '@ebda/shared/smart-layer';
import { assertValidTransition, OrderService } from '../services/order.service';

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** Why an order cannot be cancelled with the cancel tool, or null when it can (the same two checks as the tool's preview). */
// pq-allow(unused-export): pinned against the real order_cancel tool by tests/unit/assistant-cancel-chip.test.ts
export function cancelBlock(o: { status: string; paymentStatus: string }): 'paid' | 'state' | null {
  if (o.paymentStatus === 'paid' || o.paymentStatus === 'disputed') return 'paid';
  // the tool's state check lets a same-status "move" through; a chip that offers to cancel an already cancelled order is noise
  if (o.status === 'cancelled') return 'state';
  try {
    assertValidTransition(o.status as never, 'cancelled');
  } catch {
    return 'state';
  }
  return null;
}

/** The order ids this turn's order reads returned (a tool result that names an order number carries that order's `id`). */
export function orderIdsOfTurn(messages: unknown[]): string[] {
  const ids = new Set<string>();
  for (const m of messages as Array<Record<string, unknown>>) {
    if (m?.role !== 'tool' || typeof m.content !== 'string') continue;
    if (!/"orderNumber"\s*:/.test(m.content)) continue;
    for (const x of m.content.matchAll(/"id"\s*:\s*"([^"]+)"/g))
      if (new RegExp(`^${UUID.source}$`, 'i').test(x[1]!)) ids.add(x[1]!);
  }
  return [...ids];
}

/**
 * The one order the merchant is talking about, when it is cancellable in THIS store; otherwise null (no order, several orders, another store's
 * order, paid, disputed, or a state that cannot move to cancelled).
 */
export async function cancellableOrder(
  storeId: string,
  orderIds: string[],
  read: (storeId: string, id: string) => Promise<{ status: unknown; paymentStatus: unknown }> = (
    s,
    id
  ) => OrderService.getById(s, id)
): Promise<string | null> {
  if (orderIds.length !== 1) return null;
  try {
    const o = await read(storeId, orderIds[0]!);
    return cancelBlock({ status: String(o.status), paymentStatus: String(o.paymentStatus) }) ===
      null
      ? orderIds[0]!
      : null;
  } catch {
    return null; // not found in this store, or unreadable: no chip
  }
}

/** Fills the order id into the cancel chip, or removes the chip when no order was resolved (it would link nowhere). */
export function fillCancelChip(segments: Segment[], orderId: string | undefined): Segment[] {
  const out: Segment[] = [];
  for (const s of segments) {
    if (s.kind === 'cap' && s.capabilityId === 'order.cancel' && s.appPath.includes('[orderId]')) {
      if (orderId)
        out.push({ ...s, appPath: s.appPath.replace('[orderId]', encodeURIComponent(orderId)) });
      continue;
    }
    out.push(s);
  }
  return out;
}
