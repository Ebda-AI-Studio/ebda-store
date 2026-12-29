import { MoneyError, type SyncSql } from './sync-sql';
import { discountSplit } from './order-discount';
import {
  allocatePartialReturn,
  freeUnitDiscount,
  splitByPaymentMix,
  type AllocationLine,
} from './return-allocation';
import {
  productReturnAdjustment,
  type ReturnLineInput,
  type SnapshotRung,
  type TierLadderSnapshot,
} from './return-adjustment';
import { settleFiscalOnReversal } from './fiscal';
import {
  applyWalletEntry,
  refundOrder,
  reverseOrderEffects,
  shippingRefunded,
  walletSpendLeft,
} from './refund';
import {
  assertRefundable,
  assertWithinPaid,
  availableToRefund,
  heldBack,
  lineRefundedByItem,
  MANUAL_RETURN_METHODS,
  NO_RESTOCK_CONDITION,
  recordTrimmedCredit,
  refundableBalance,
} from './refundable';
import {
  addPaymentEvent,
  REFUND_CLAIM_EVENT,
  REFUND_EXECUTED_EVENT,
  REFUND_INDETERMINATE_EVENT,
  REFUND_RECONCILED_EVENT,
  REFUND_RELEASED_EVENT,
} from './payments';
import { IN_FLIGHT_CLAIM_WINDOW_MS } from '../../../shared/src/refunds/refund-settlement';
import {
  clampLinesToRoom,
  everyUnitReturned,
  healableAccountId,
  postEntry,
  postRefundJournal,
  refundCashAccountId,
  refundDebitLines,
  refundJournalHeadroom,
  refundVat,
  systemAccountId,
  type JournalLine,
} from './ledger';
import { deliveryFeeOfOrder, goodsTaxOf, shippingVatOf } from './delivery-fee';
import { recordClampedRefundJournal } from './refundable';

/**
 * The Return row lifecycle and the partial-return journal on the StoreDO (INFRA-CF-1 last-mile R1, Ruling CF-RETURNS-1).
 * Ports `ReturnService` (create, updateStatus / approve / reject / markReceived, updateTracking, complete) and
 * `postPartialReturnJournal` / `postAmountOnlyRefundJournal` of the Worker. Every operation is ONE section of the
 * StoreDO (`moneyOp` -> `runMoneyOp`, with the optional marker-row idempotency key `_money_ops`, Ruling CF-MONEY-1).
 *
 *   returnCreate     ReturnService.create             validation, claimed-quantity check, refund estimate, rows
 *   returnStatus     ReturnService.updateStatus       approve / reject / ship / receive / any status the route allows
 *   returnTracking   ReturnService.updateTracking
 *   returnClaim      ReturnService.complete (start)   status + atomic claim (`refunded_at`) + the plan the Worker needs for the
 *                                                     gateway call (full/partial, allocation, wallet share)
 *   returnFinish     ReturnService.complete (end)     the completion row, tier items, wallet credits, stock effects, arming
 *   returnRelease    complete()'s catch               releases the claim while no money moved
 *   journalPartialReturn / journalAmountOnlyRefund    the two GL adjustments of `partial-return-posting.ts`
 *
 * What the single thread replaces: `lockOrderReturns` / `lockOrderReturnsBounded` (advisory locks) become the claim itself
 * (`refunded_at`): a second claim on ANY return of the order is `RETURN_ORDER_BUSY` 409 (create and complete), so the
 * cumulative allocation never reads a sibling's work as "not there yet"; the `FOR UPDATE` of the sale entry is moot.
 *
 * Differences kept (found by the contract test): none in rows or answers; the refund money legs of a gateway completion are
 * still sent by the Worker (the provider call cannot live in a section) between `returnClaim` and `returnFinish`.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const RETURN_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'shipped',
  'received',
  'inspecting',
  'completed',
  'cancelled',
] as const;
const GATEWAY_REFUND_METHODS = ['original', 'gateway', 'original_payment'];
const RETURN_WALLET_SHARE_KEY_PREFIX = 'return-wallet-share:';
const BACKORDER_CANCEL_MARKER = 'backorder_line_cancelled';

type Row = Record<string, unknown>;
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

const sid = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || v.length < 1 || v.length > 200)
    throw new MoneyError('BAD_ARGS', `${what} is required`, 400);
  return v;
};
const optStr = (v: unknown, max = 4000): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || v.length > max) throw new MoneyError('BAD_ARGS', 'text', 400);
  return v;
};

// ---------------------------------------------------------------- readers

function loadReturn(db: SyncSql, storeId: string, returnId: string): Row {
  const r = db.all('SELECT * FROM returns WHERE id = ?1 AND store_id = ?2', [returnId, storeId])[0];
  if (!r) throw new MoneyError('NOT_FOUND', 'Return request not found', 404);
  return r;
}
function returnItems(db: SyncSql, returnId: string): Row[] {
  return db.all('SELECT * FROM return_items WHERE return_id = ?1 ORDER BY rowid', [returnId]);
}

interface OrderLine {
  id: string;
  productId: string;
  variantId: string | null;
  bundleGroupId: string | null;
  bundleName: string | null;
  quantity: number;
  price: number;
  listPrice: number | null;
  priceSource: string | null;
  priceTierMinQty: number | null;
  tierLadder: unknown;
  goldSnapshot: boolean;
  costPrice: number | null;
  productName: string;
  /** see AllocationLine.discountShare */
  discountShare: number | null;
}
function orderLines(db: SyncSql, storeId: string, orderId: string): OrderLine[] {
  const split = discountSplit(db, storeId, orderId);
  return db
    .all(
      `SELECT id, product_id, variant_id, bundle_group_id, bundle_name, quantity, free_quantity, price, list_price,
              price_source, price_tier_min_qty, tier_ladder, gold_snapshot, cost_price, product_name
         FROM order_items WHERE order_id = ?1 ORDER BY rowid`,
      [orderId]
    )
    .map(r => {
      let ladder: unknown = null;
      if (typeof r.tier_ladder === 'string') {
        try {
          ladder = JSON.parse(r.tier_ladder);
        } catch {
          ladder = null;
        }
      }
      return {
        id: r.id as string,
        productId: r.product_id as string,
        variantId: (r.variant_id as string | null) ?? null,
        bundleGroupId: (r.bundle_group_id as string | null) ?? null,
        bundleName: (r.bundle_name as string | null) ?? null,
        quantity: r.quantity as number,
        freeQuantity: (r.free_quantity as number | null) ?? 0,
        price: r.price as number,
        listPrice: (r.list_price as number | null) ?? null,
        priceSource: (r.price_source as string | null) ?? null,
        priceTierMinQty: (r.price_tier_min_qty as number | null) ?? null,
        tierLadder: ladder,
        goldSnapshot: r.gold_snapshot !== null && r.gold_snapshot !== undefined,
        costPrice: (r.cost_price as number | null) ?? null,
        productName: r.product_name as string,
        discountShare: split?.get(r.id as string) ?? null,
      };
    });
}

/** `loadBackorderCancelledQty`: units single-line backorder cancels took back, from their order_events markers. */
function backorderCancelled(
  db: SyncSql,
  storeId: string,
  orderId: string,
  excludeKey?: string
): { qty: Map<string, number>; reasons: Map<string, string | null> } {
  const qty = new Map<string, number>();
  const reasons = new Map<string, string | null>();
  for (const m of db.all(
    'SELECT metadata FROM order_events WHERE store_id = ?1 AND order_id = ?2 AND to_status = ?3',
    [storeId, orderId, BACKORDER_CANCEL_MARKER]
  )) {
    let meta: {
      refundKey?: unknown;
      reason?: unknown;
      items?: Array<{ orderItemId?: unknown; quantity?: unknown }>;
    } | null = null;
    try {
      meta = JSON.parse(String(m.metadata));
    } catch {
      meta = null;
    }
    if (typeof meta?.refundKey !== 'string') continue;
    reasons.set(meta.refundKey, typeof meta.reason === 'string' ? meta.reason : null);
    if (meta.refundKey === excludeKey || !Array.isArray(meta.items)) continue;
    for (const it of meta.items) {
      if (typeof it?.orderItemId !== 'string' || typeof it?.quantity !== 'number') continue;
      qty.set(it.orderItemId, (qty.get(it.orderItemId) ?? 0) + it.quantity);
    }
  }
  return { qty, reasons };
}

/** `loadPriorReversedQty`: completed returns (type return / refund) plus backorder cancels, excluding `excludeKey`. */
function priorReversed(db: SyncSql, storeId: string, orderId: string, excludeKey?: string) {
  const bo = backorderCancelled(db, storeId, orderId, excludeKey);
  const prevQty = bo.qty;
  const reasons = bo.reasons;
  let prevAdjustment = 0;
  for (const ret of db.all(
    `SELECT id, reason FROM returns WHERE store_id = ?1 AND order_id = ?2 AND status = 'completed' AND type IN ('return', 'refund')`,
    [storeId, orderId]
  )) {
    reasons.set(ret.id as string, (ret.reason as string | null) ?? null);
    if (ret.id === excludeKey) continue;
    for (const it of db.all(
      'SELECT order_item_id, quantity, tier_adjustment FROM return_items WHERE return_id = ?1',
      [ret.id]
    )) {
      prevQty.set(
        it.order_item_id as string,
        (prevQty.get(it.order_item_id as string) ?? 0) + num(it.quantity)
      );
      prevAdjustment += num(it.tier_adjustment);
    }
  }
  return { prevQty, reasons, prevAdjustment };
}

function orderMoney(db: SyncSql, storeId: string, orderId: string) {
  const o = db.all(
    `SELECT id, customer_id, order_number, status, subtotal, discount, tax, tax_included_in_price, taxable_amount, shipping, wallet_amount, total,
            delivered_at, updated_at, locale
       FROM orders WHERE id = ?1 AND store_id = ?2 AND deleted_at IS NULL`,
    [orderId, storeId]
  )[0];
  return o
    ? {
        id: o.id as string,
        customerId: (o.customer_id as string | null) ?? null,
        orderNumber: o.order_number as string,
        status: o.status as string,
        subtotal: num(o.subtotal),
        discount: num(o.discount),
        tax: num(o.tax),
        goodsTax: goodsTaxOf(o),
        shippingVat: shippingVatOf(o),
        deliveryFee: deliveryFeeOfOrder(o),
        taxIncludedInPrice: o.tax_included_in_price === 1,
        shipping: num(o.shipping),
        walletAmount: num(o.wallet_amount),
        total: num(o.total),
        deliveredAt: (o.delivered_at as number | null) ?? null,
        updatedAt: num(o.updated_at),
      }
    : null;
}

// ---------------------------------------------------------------- tier adjustment (ReturnService.lineAdjustmentsFrom)

interface ReturnLineAdjustment {
  returnItemId: string;
  orderItemId: string;
  productName: string;
  quantity: number;
  keptQty: number;
  tierMinQty: number | null;
  standardRefund: number;
  adjustment: number;
  adjustedRefund: number;
  shortfall: number;
  carriedIn: number;
  carryDelta: number;
  carryWaived: number;
  keptUnitMinor: number;
  reason: 'none' | 'kept_below_tier' | 'released';
  overridden: boolean;
  overrideReason: string | null;
}
type Overrides = Record<string, { amountMinor: number; reason: string }>;

function ladderOf(raw: unknown): TierLadderSnapshot | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as { rungs?: unknown; groupPercentMinor?: unknown };
  if (!Array.isArray(o.rungs)) return null;
  const g = o.groupPercentMinor;
  if (g !== null && !Number.isInteger(g)) return null;
  const rungs: SnapshotRung[] = [];
  for (const r of o.rungs) {
    const x = r as { minQty?: unknown; priceMinor?: unknown; variant?: unknown; group?: unknown };
    if (
      !Number.isInteger(x?.minQty) ||
      !Number.isInteger(x?.priceMinor) ||
      typeof x.variant !== 'boolean' ||
      typeof x.group !== 'boolean'
    )
      return null;
    rungs.push({
      minQty: x.minQty as number,
      priceMinor: x.priceMinor as number,
      variant: x.variant,
      group: x.group,
    });
  }
  return { rungs, groupPercentMinor: g as number | null };
}

function lineAdjustmentsFrom(
  orderItems: readonly OrderLine[],
  prevQty: ReadonlyMap<string, number>,
  retainedRows: ReadonlyArray<{ orderItemId: string; tierAdjustment: number; tierCarry: number }>,
  items: Array<{ id: string; orderItemId: string; quantity: number; productName: string }>,
  overrides: Overrides
): { lines: ReturnLineAdjustment[]; total: number } {
  for (const key of Object.keys(overrides))
    if (!items.some(i => i.id === key))
      throw new MoneyError(
        'OVERRIDE_UNKNOWN_ITEM',
        'A refund override names an item that is not on this return.',
        400
      );
  const lineById = new Map(orderItems.map(o => [o.id, o]));
  const scopeOf = (o: OrderLine): string | null => (o.bundleGroupId === null ? o.productId : null);

  const running = new Map(prevQty);
  const returningOf = new Map<string, number>();
  for (const it of items) {
    const oi = lineById.get(it.orderItemId);
    if (!oi) continue;
    const before = Math.min(running.get(oi.id) ?? 0, oi.quantity);
    const returning = Math.max(0, Math.min(it.quantity, oi.quantity - before));
    running.set(oi.id, before + returning);
    returningOf.set(it.id, returning);
  }

  const retainedByProduct = new Map<string, number>();
  const carriedByProduct = new Map<string, number>();
  for (const r of retainedRows) {
    const oi = lineById.get(r.orderItemId);
    const scope = oi ? scopeOf(oi) : null;
    if (scope !== null) {
      retainedByProduct.set(scope, (retainedByProduct.get(scope) ?? 0) + r.tierAdjustment);
      carriedByProduct.set(scope, (carriedByProduct.get(scope) ?? 0) + r.tierCarry);
    }
  }

  const perItem = new Map<
    string,
    {
      adjustment: number;
      keptUnitMinor: number;
      keptQty: number;
      shortfall: number;
      carriedIn: number;
      carryDelta: number;
      carryWaived: number;
    }
  >();
  const products = new Set<string>();
  for (const it of items) {
    const oi = lineById.get(it.orderItemId);
    const scope = oi ? scopeOf(oi) : null;
    if (scope !== null && returningOf.has(it.id)) products.add(scope);
  }
  for (const productId of products) {
    const scopeLines = orderItems.filter(o => scopeOf(o) === productId);
    const scopeItems = items.filter(
      it => returningOf.has(it.id) && lineById.get(it.orderItemId)?.productId === productId
    );
    const res = productReturnAdjustment(
      scopeLines.map(
        (o): ReturnLineInput => ({
          key: o.id,
          variantId: o.variantId,
          quantity: o.quantity,
          paidUnitMinor: o.price,
          listMinor: o.listPrice,
          priceSource: (o.priceSource as ReturnLineInput['priceSource']) ?? null,
          tierMinQty: o.priceTierMinQty,
          ladder: ladderOf(o.tierLadder),
          returnedBefore: Math.min(prevQty.get(o.id) ?? 0, o.quantity),
          returning: scopeItems
            .filter(it => it.orderItemId === o.id)
            .reduce((n, it) => n + returningOf.get(it.id)!, 0),
        })
      ),
      scopeItems
        .filter(it => lineById.get(it.orderItemId)!.bundleGroupId === null)
        .map(it => ({ key: it.id, lineKey: it.orderItemId, returning: returningOf.get(it.id)! })),
      retainedByProduct.get(productId) ?? 0,
      Math.max(0, carriedByProduct.get(productId) ?? 0)
    );
    const waived = scopeItems.some(it => overrides[it.id] !== undefined);
    const carryOut = waived ? 0 : res.shortfall;
    res.items.forEach((r, i) =>
      perItem.set(r.key, {
        adjustment: r.adjustment,
        keptUnitMinor: r.keptUnitMinor,
        keptQty: res.keptQty,
        shortfall: i === 0 ? carryOut : 0,
        carriedIn: i === 0 ? res.carriedIn : 0,
        carryDelta: i === 0 ? carryOut - res.carriedIn : 0,
        carryWaived: i === 0 && waived ? res.shortfall : 0,
      })
    );
  }

  const lines: ReturnLineAdjustment[] = [];
  let total = 0;
  for (const it of items) {
    const oi = lineById.get(it.orderItemId);
    if (!oi || !returningOf.has(it.id)) continue;
    const returning = returningOf.get(it.id)!;
    const standardRefund = oi.price * returning;
    const computed = perItem.get(it.id) ?? {
      adjustment: 0,
      keptUnitMinor: oi.price,
      keptQty: oi.quantity - (running.get(oi.id) ?? 0),
      shortfall: 0,
      carriedIn: 0,
      carryDelta: 0,
      carryWaived: 0,
    };
    let adjustment = computed.adjustment;
    let overridden = false;
    let overrideReason: string | null = null;
    const ov = overrides[it.id];
    if (ov) {
      if (
        !Number.isInteger(ov.amountMinor) ||
        ov.amountMinor < 0 ||
        ov.amountMinor > standardRefund
      )
        throw new MoneyError(
          'OVERRIDE_OUT_OF_RANGE',
          'A refund override must be between 0 and the standard refund for that item.',
          400
        );
      adjustment = standardRefund - ov.amountMinor;
      overridden = true;
      overrideReason = ov.reason;
    }
    total += adjustment;
    lines.push({
      returnItemId: it.id,
      orderItemId: oi.id,
      productName: it.productName,
      quantity: returning,
      keptQty: computed.keptQty,
      tierMinQty: oi.priceSource === 'tier' ? oi.priceTierMinQty : null,
      standardRefund,
      adjustment,
      adjustedRefund: standardRefund - adjustment,
      shortfall: computed.shortfall,
      carriedIn: computed.carriedIn,
      carryDelta: computed.carryDelta,
      carryWaived: computed.carryWaived,
      keptUnitMinor: computed.keptUnitMinor,
      reason: adjustment > 0 ? 'kept_below_tier' : adjustment < 0 ? 'released' : 'none',
      overridden,
      overrideReason,
    });
  }
  return { lines, total };
}

function computeLineAdjustments(
  db: SyncSql,
  storeId: string,
  returnId: string | null,
  orderId: string,
  lines: OrderLine[],
  items: Array<{ id: string; orderItemId: string; quantity: number; productName: string }>,
  overrides: Overrides
) {
  const { prevQty } = priorReversed(db, storeId, orderId, returnId ?? undefined);
  const retained = db
    .all(
      `SELECT ri.order_item_id, ri.tier_adjustment, ri.tier_carry
         FROM return_items ri JOIN returns r ON r.id = ri.return_id
        WHERE r.store_id = ?1 AND r.order_id = ?2 AND r.status = 'completed' AND r.id <> ?3`,
      [storeId, orderId, returnId ?? '']
    )
    .map(r => ({
      orderItemId: r.order_item_id as string,
      tierAdjustment: num(r.tier_adjustment),
      tierCarry: num(r.tier_carry),
    }));
  return lineAdjustmentsFrom(lines, prevQty, retained, items, overrides);
}

// ---------------------------------------------------------------- create

export interface ReturnCreateArgs {
  storeId: string;
  orderId: string;
  /** the shopper's account id (required unless `byMerchant` or `guest`). Never null: a guest return says `guest: true`. */
  customerId?: string;
  /**
   * Ruling GUEST-RET-1 / GUEST-RETURN-MARKER-1: a SHOPPER-opened return on a GUEST order (no account). The order is matched by
   * `customer_id IS NULL` (the route authenticated the shopper by order number + the order's phone/email) and the row stores the
   * `guest:<orderId>` marker. Account shoppers keep `customer_id = ?3`.
   */
  guest?: boolean;
  type: string;
  reason: string;
  reasonDetail?: string;
  customerNotes?: string;
  items?: Array<{
    orderItemId: string;
    productId: string;
    productName: string;
    quantity: number;
    reason?: string;
    condition?: string;
    /** merchant-created returns only: `false` = the goods do NOT go back on the shelf (stored as condition `no_restock`). */
    restock?: boolean;
  }>;
  bundleGroupIds?: string[];
  /**
   * STORE-QA-76: the MERCHANT opens this return from the admin (a phone request, a partial refund). The order's own customer
   * is used (no customer match), the customer-facing return window does not bind the merchant's own decision, and the item
   * list may carry a per-line `restock` choice. Never set from a shopper-facing route. A guest order (no customer) is allowed:
   * `returns.customer_id` is NOT NULL, so the row carries the `guest:<orderId>` marker (GUEST-RET-1); it matches no account.
   */
  byMerchant?: boolean;
  now?: number;
}

/**
 * `returns.customer_id` is NOT NULL and a guest order has no account, so a merchant-opened return on a guest order stores this
 * marker (never a users.id: no wallet, no loyalty, no socket/email recipient is ever resolved from it).
 */
const GUEST_RETURN_PREFIX = 'guest:';
export const guestReturnCustomerId = (orderId: string): string =>
  `${GUEST_RETURN_PREFIX}${orderId}`;
export const isGuestReturnCustomer = (customerId: unknown): boolean =>
  typeof customerId === 'string' && customerId.startsWith(GUEST_RETURN_PREFIX);

/** return_items.condition marker: the merchant chose not to restock this line (damaged / not resellable). */

function returnNumber(now: number): string {
  const b = new Uint8Array(3);
  crypto.getRandomValues(b);
  const hex = Array.from(b, x => x.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `RET-${now.toString(36).toUpperCase()}-${hex}`;
}

/** Another return of the order is being completed right now (its claim is `refunded_at`): the lock of `lockOrderReturns`. */
function assertOrderNotBusy(db: SyncSql, storeId: string, orderId: string, exceptReturn?: string) {
  const busy = db.all(
    `SELECT id FROM returns WHERE store_id = ?1 AND order_id = ?2 AND status IN ('received', 'inspecting')
        AND refunded_at IS NOT NULL AND id <> ?3 LIMIT 1`,
    [storeId, orderId, exceptReturn ?? '']
  )[0];
  if (busy)
    throw new MoneyError(
      'RETURN_ORDER_BUSY',
      'Another return on this order is being processed. Please try again in a moment.',
      409
    );
}

export function createReturn(db: SyncSql, a: ReturnCreateArgs): { returnId: string } {
  const storeId = sid(a.storeId, 'storeId');
  const now = a.now ?? Date.now();
  if (!['return', 'exchange', 'refund'].includes(a.type))
    throw new MoneyError('BAD_ARGS', 'type', 400);
  const reason = optStr(a.reason, 2000);
  if (reason === null) throw new MoneyError('BAD_ARGS', 'reason is required', 400);

  return db.transactionSync(() => {
    const o = db.all(
      a.byMerchant
        ? `SELECT id, order_number, updated_at, delivered_at, customer_id FROM orders
            WHERE id = ?1 AND store_id = ?2 AND status = 'delivered' AND deleted_at IS NULL`
        : a.guest
          ? `SELECT id, order_number, updated_at, delivered_at, customer_id FROM orders
            WHERE id = ?1 AND store_id = ?2 AND customer_id IS NULL AND status = 'delivered' AND deleted_at IS NULL`
          : `SELECT id, order_number, updated_at, delivered_at, customer_id FROM orders
            WHERE id = ?1 AND store_id = ?2 AND customer_id = ?3 AND status = 'delivered' AND deleted_at IS NULL`,
      a.byMerchant || a.guest
        ? [sid(a.orderId, 'orderId'), storeId]
        : [sid(a.orderId, 'orderId'), storeId, sid(a.customerId, 'customerId')]
    )[0];
    if (!o)
      throw new MoneyError('INVALID_ORDER', 'Order not found or not eligible for return', 400);
    // a shopper-opened return: an account shopper matched `customer_id = ?3`; a guest (`guest: true`) matched a NULL-customer order
    const returnCustomerId =
      a.byMerchant || a.guest
        ? typeof o.customer_id === 'string'
          ? o.customer_id
          : guestReturnCustomerId(o.id as string)
        : (a.customerId as string);
    const lines = orderLines(db, storeId, o.id as string);

    // the merchant's published return window binds the seller (evaluateReturnWindow)
    const days = (
      db.all('SELECT return_window_days FROM store_config WHERE store_id = ?1', [storeId])[0] as
        | { return_window_days: number | null }
        | undefined
    )?.return_window_days;
    if (!a.byMerchant && days !== null && days !== undefined) {
      const closesAt = days > 0 ? num(o.delivered_at ?? o.updated_at) + days * DAY_MS : null;
      if (days <= 0 || now > (closesAt as number))
        throw new MoneyError(
          'RETURN_WINDOW_CLOSED',
          days <= 0
            ? 'This store does not accept returns'
            : 'The return window for this order has closed',
          422,
          {
            reason: days <= 0 ? 'NOT_ACCEPTED' : 'EXPIRED',
            returnWindowDays: days,
            closesAt: closesAt === null ? null : new Date(closesAt).toISOString(),
          }
        );
    }

    type In = NonNullable<ReturnCreateArgs['items']>[number];
    const groupItems: In[] = [];
    for (const groupId of Array.from(new Set(a.bundleGroupIds ?? []))) {
      const groupLines = lines.filter(l => l.bundleGroupId === groupId);
      if (groupLines.length === 0)
        throw new MoneyError(
          'INVALID_BUNDLE_GROUP',
          `Bundle group ${groupId} was not found on this order`,
          400
        );
      for (const l of groupLines)
        groupItems.push({
          orderItemId: l.id,
          productId: l.productId,
          productName: l.productName,
          quantity: l.quantity,
        });
    }
    for (const item of a.items ?? []) {
      const line = lines.find(l => l.id === item.orderItemId);
      if (line?.bundleGroupId)
        throw new MoneyError(
          'bundle_returns_are_atomic',
          `"${line.bundleName ?? 'This bundle'}" can only be returned as a complete box. Select the bundle group instead of an individual component.`,
          422
        );
    }
    if (a.type === 'exchange') {
      const gold = lines.find(
        l => (a.items ?? []).some(i => i.orderItemId === l.id) && l.goldSnapshot
      );
      if (gold)
        throw new MoneyError(
          'GOLD_EXCHANGE_UNSUPPORTED',
          'A gold-priced piece cannot be exchanged. Return it and place a new order.',
          409,
          { messageAr: 'القطعة المسعّرة بالدهب مبتتبدّلش. رجّعها واعمل طلب جديد.' }
        );
    }
    const items: In[] = [...(a.items ?? []), ...groupItems];
    if (items.length === 0)
      throw new MoneyError(
        'NO_ITEMS',
        'At least one item or bundle group must be selected for return',
        400
      );

    assertOrderNotBusy(db, storeId, o.id as string);
    const claimed = backorderCancelled(db, storeId, o.id as string).qty;
    for (const [itemId, q] of lineRefundedByItem(db, storeId, o.id as string))
      claimed.set(itemId, (claimed.get(itemId) ?? 0) + q);
    for (const r of db.all(
      `SELECT ri.order_item_id, ri.quantity FROM return_items ri JOIN returns r ON r.id = ri.return_id
        WHERE r.store_id = ?1 AND r.order_id = ?2 AND r.status NOT IN ('rejected', 'cancelled')`,
      [storeId, o.id]
    ))
      claimed.set(
        r.order_item_id as string,
        (claimed.get(r.order_item_id as string) ?? 0) + num(r.quantity)
      );
    for (const item of items) {
      const line = lines.find(l => l.id === item.orderItemId);
      if (!line)
        throw new MoneyError('INVALID_ITEM', `Order item ${item.orderItemId} not found`, 400);
      if (!Number.isInteger(item.quantity) || item.quantity < 1)
        throw new MoneyError('INVALID_QUANTITY', 'Quantity must be at least 1', 400);
      const already = claimed.get(item.orderItemId) ?? 0;
      if (already + item.quantity > line.quantity)
        throw new MoneyError(
          'INVALID_QUANTITY',
          'Quantity exceeds remaining returnable quantity for this item',
          400
        );
      claimed.set(item.orderItemId, already + item.quantity);
    }

    const gross = items.reduce(
      (t, item) => t + (lines.find(l => l.id === item.orderItemId)?.price ?? 0) * item.quantity,
      0
    );
    const thisQty = new Map<string, number>();
    for (const item of items)
      thisQty.set(item.orderItemId, (thisQty.get(item.orderItemId) ?? 0) + item.quantity);
    const fullEstimate =
      lines.length > 0 && lines.every(l => (thisQty.get(l.id) ?? 0) >= l.quantity);
    const estimatedAdjustment =
      fullEstimate || !lines.some(l => l.priceSource === 'tier')
        ? 0
        : computeLineAdjustments(
            db,
            storeId,
            null,
            o.id as string,
            lines,
            items.map((item, i) => ({
              id: `estimate-${i}`,
              orderItemId: item.orderItemId,
              quantity: item.quantity,
              productName: item.productName,
            })),
            {}
          ).total;

    const returnId = crypto.randomUUID();
    db.run(
      `INSERT INTO returns (id, store_id, order_id, customer_id, return_number, type, status, reason, reason_detail, refund_amount,
                            customer_notes, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', ?7, ?8, ?9, ?10, ?11, ?11)`,
      [
        returnId,
        storeId,
        o.id,
        returnCustomerId,
        returnNumber(now),
        a.type,
        reason,
        optStr(a.reasonDetail),
        Math.max(0, gross - estimatedAdjustment),
        optStr(a.customerNotes),
        now,
      ]
    );
    for (const item of items)
      db.run(
        `INSERT INTO return_items (id, return_id, order_item_id, product_id, product_name, quantity, reason, condition)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
        [
          crypto.randomUUID(),
          returnId,
          item.orderItemId,
          sid(item.productId, 'productId'),
          sid(item.productName, 'productName'),
          item.quantity,
          optStr(item.reason, 2000),
          a.byMerchant && item.restock === false
            ? NO_RESTOCK_CONDITION
            : item.condition === NO_RESTOCK_CONDITION
              ? null // the marker is the merchant's alone: a shopper-supplied value never skips a restock
              : optStr(item.condition, 200),
        ]
      );
    return { returnId };
  });
}

// ---------------------------------------------------------------- status / tracking

export function setReturnStatus(
  db: SyncSql,
  a: {
    storeId: string;
    returnId: string;
    status: string;
    userId: string;
    notes?: string;
    now?: number;
  }
): { returnId: string; status: string } {
  const now = a.now ?? Date.now();
  if (!(RETURN_STATUSES as readonly string[]).includes(a.status))
    throw new MoneyError('BAD_STATUS', 'status', 400);
  // cancelling has its own guarded op (`cancelReturn`): no refund started, a reason, an order event
  if (a.status === 'cancelled') throw new MoneyError('BAD_STATUS', 'use returnCancel', 400);
  return db.transactionSync(() => {
    loadReturn(db, a.storeId, sid(a.returnId, 'returnId'));
    const sets: string[] = ['status = ?1', 'updated_at = ?2'];
    const params: unknown[] = [a.status, now];
    const set = (col: string, v: unknown) => {
      params.push(v);
      sets.push(`${col} = ?${params.length}`);
    };
    if (a.notes !== undefined) set('admin_notes', optStr(a.notes));
    switch (a.status) {
      case 'approved':
        set('approved_by', sid(a.userId, 'userId'));
        set('approved_at', now);
        break;
      case 'rejected':
        set('rejected_by', sid(a.userId, 'userId'));
        set('rejected_at', now);
        if (a.notes !== undefined) set('rejection_reason', optStr(a.notes));
        break;
      case 'shipped':
        set('shipped_at', now);
        break;
      case 'received':
        set('received_at', now);
        break;
      case 'completed':
        set('refunded_at', now);
        break;
    }
    params.push(a.returnId, a.storeId);
    db.run(
      `UPDATE returns SET ${sets.join(', ')} WHERE id = ?${params.length - 1} AND store_id = ?${params.length}`,
      params
    );
    return { returnId: a.returnId, status: a.status };
  });
}

/**
 * RETURN-CANCEL-1216 (row 3354): the merchant cancels a return that was approved (or is still on its way, received or inspecting)
 * until its refund is claimed or paid. It moves NO money and NO stock: nothing was refunded, and the units it held are free again
 * because every reader of returned quantities skips `cancelled`. Refused once the refund started (`refunded_at` is the claim, an
 * unreleased gateway claim, or wallet credit written for this return). A repeat answers the same state, with no second event.
 */
export function cancelReturn(
  db: SyncSql,
  a: { storeId: string; returnId: string; userId: string; reason: string; now?: number }
): { returnId: string; status: 'cancelled'; changed: boolean } {
  const now = a.now ?? Date.now();
  const reason = optStr(typeof a.reason === 'string' ? a.reason.trim() : a.reason, 300);
  if (!reason) throw new MoneyError('BAD_ARGS', 'a reason is required to cancel a return', 400);
  return db.transactionSync(() => {
    const ret = loadReturn(db, a.storeId, sid(a.returnId, 'returnId'));
    if (ret.status === 'cancelled')
      return { returnId: a.returnId, status: 'cancelled', changed: false };
    if (!['approved', 'shipped', 'received', 'inspecting'].includes(String(ret.status)))
      throw new MoneyError(
        'RETURN_NOT_CANCELLABLE',
        'Only an approved return that is not paid yet can be cancelled.',
        409
      );
    const orderId = ret.order_id as string | null;
    const started =
      (ret.refunded_at !== null && ret.refunded_at !== undefined) ||
      (orderId !== null &&
        outstandingClaims(db, a.storeId, orderId, `return:${a.returnId}`).length > 0) ||
      db.all(
        `SELECT 1 AS x FROM wallet_transactions WHERE store_id = ?1 AND return_id = ?2 AND type = 'refund_credit' LIMIT 1`,
        [a.storeId, a.returnId]
      ).length > 0;
    if (started)
      throw new MoneyError(
        'RETURN_REFUND_STARTED',
        'The refund of this return has started, so it cannot be cancelled.',
        409
      );
    db.run(
      `UPDATE returns SET status = 'cancelled', admin_notes = ?1, updated_at = ?2 WHERE id = ?3 AND store_id = ?4 AND refunded_at IS NULL`,
      [reason, now, a.returnId, a.storeId]
    );
    if (orderId)
      db.run(
        `INSERT INTO order_events (id, store_id, order_id, from_status, to_status, actor_id, metadata, created_at) VALUES (?1, ?2, ?3, NULL, 'return_cancelled', ?4, ?5, ?6)`,
        [
          crypto.randomUUID(),
          a.storeId,
          orderId,
          sid(a.userId, 'userId'),
          JSON.stringify({ returnId: a.returnId, previous: ret.status, reason }),
          now,
        ]
      );
    return { returnId: a.returnId, status: 'cancelled', changed: true };
  });
}

export function setReturnTracking(
  db: SyncSql,
  a: { storeId: string; returnId: string; trackingNumber: string; now?: number }
): { returnId: string } {
  return db.transactionSync(() => {
    loadReturn(db, a.storeId, sid(a.returnId, 'returnId'));
    db.run(
      'UPDATE returns SET tracking_number = ?1, updated_at = ?2 WHERE id = ?3 AND store_id = ?4',
      [optStr(a.trackingNumber, 200), a.now ?? Date.now(), a.returnId, a.storeId]
    );
    return { returnId: a.returnId };
  });
}

// ---------------------------------------------------------------- refund claims of a return (payment.factory twins)

/** The events of `refundKey`. A release names only its claim, so the order's releases all come along: match them by claimId. */
function refundEvents(
  db: SyncSql,
  storeId: string,
  orderId: string,
  refundKey: string,
  types: string[]
) {
  return db
    .all(
      `SELECT payment_id, event_type, provider, details FROM payment_events
        WHERE store_id = ?1 AND order_id = ?2 AND event_type IN (${types.map(() => '?').join(', ')})
          AND (event_type = '${REFUND_RELEASED_EVENT}' OR json_extract(details, '$.refundKey') = ?${types.length + 3})`,
      [storeId, orderId, ...types, refundKey]
    )
    .map(r => {
      let d: Record<string, unknown> = {};
      try {
        d = JSON.parse(String(r.details)) as Record<string, unknown>;
      } catch {
        d = {};
      }
      return {
        paymentId: r.payment_id as string,
        type: r.event_type as string,
        provider: (r.provider as string | null) ?? null,
        d,
      };
    });
}
/** findOutstandingRefundClaims: claims for `refundKey` not yet released (the claim row of an unreleased refund). */
function outstandingClaims(
  db: SyncSql,
  storeId: string,
  orderId: string,
  refundKey: string
): string[] {
  const claimed = new Set<string>();
  const released = new Set<string>();
  for (const e of refundEvents(db, storeId, orderId, refundKey, [
    REFUND_CLAIM_EVENT,
    REFUND_RELEASED_EVENT,
  ])) {
    const id = e.d.claimId;
    if (typeof id !== 'string') continue;
    (e.type === REFUND_CLAIM_EVENT ? claimed : released).add(id);
  }
  return [...claimed].filter(id => !released.has(id));
}
/** What the provider was sent for this return: the sum of its unreleased claims; null when there is none. */
function sentToGateway(
  db: SyncSql,
  storeId: string,
  orderId: string | null,
  returnId: string
): number | null {
  if (!orderId) return null;
  const key = `return:${returnId}`;
  const open = new Set(outstandingClaims(db, storeId, orderId, key));
  const sent = refundEvents(db, storeId, orderId, key, [REFUND_CLAIM_EVENT]).reduce(
    (s, e) => s + (open.has(String(e.d.claimId)) ? num(e.d.amount) : 0),
    0
  );
  return sent > 0 ? sent : null;
}
/** With no answer from the payment company, Kashier may be recorded at once, any other this long after the send. */
const UNANSWERED_RECORD_WAIT_MS = 3 * 24 * 60 * 60 * 1000;
/** When these open claims may first be recorded by hand, if that is still ahead; null = now. */
function recordableFrom(
  db: SyncSql,
  storeId: string,
  orderId: string,
  claimIds: string[],
  now: number
): number | null {
  const waits = claimIds.map(claimId => {
    const rows = db.all(
      `SELECT event_type, provider, created_at FROM payment_events
        WHERE store_id = ?1 AND order_id = ?2 AND json_extract(details, '$.claimId') = ?3 AND event_type IN (?4, ?5)`,
      [storeId, orderId, claimId, REFUND_CLAIM_EVENT, REFUND_EXECUTED_EVENT]
    );
    if (rows.some(r => r.event_type === REFUND_EXECUTED_EVENT) || rows[0]?.provider === 'kashier')
      return 0;
    return num(rows[0]?.created_at) + UNANSWERED_RECORD_WAIT_MS;
  });
  const from = Math.max(0, ...waits);
  return from > now ? from : null;
}
/**
 * "Record only" of a return the company was already sent the money for. Its claim was never given back, so the payment already
 * counts that money: recording it by hand as a payout of its own would count it twice, and every refund gate then refused it.
 * It is recorded as the card refund it is. `running`: a call with no outcome yet that may still be answering.
 */
function sentByCard(
  db: SyncSql,
  a: { storeId: string; refundMethod: string; returnId: string; now: number },
  orderId: unknown
): { amount: number | null; running: boolean; from: number | null } | null {
  if (a.refundMethod !== 'manual' || typeof orderId !== 'string') return null;
  const open = outstandingClaims(db, a.storeId, orderId, `return:${a.returnId}`);
  if (open.length === 0) return null;
  const running = open.some(
    claimId =>
      db.all(
        `SELECT 1 AS x FROM payment_events
          WHERE store_id = ?1 AND order_id = ?2 AND json_extract(details, '$.claimId') = ?3
            AND (event_type IN (?4, ?5) OR created_at < ?6) LIMIT 1`,
        [
          a.storeId,
          orderId,
          claimId,
          REFUND_EXECUTED_EVENT,
          REFUND_INDETERMINATE_EVENT,
          a.now - IN_FLIGHT_CLAIM_WINDOW_MS,
        ]
      ).length === 0
  );
  return {
    amount: sentToGateway(db, a.storeId, orderId, a.returnId),
    running,
    from: recordableFrom(db, a.storeId, orderId, open, a.now),
  };
}

/** The plan of recording a card refund already sent: the provider is not called again, the wallet share goes back with it. */
const asRecorded = (plan: ReturnPlan): ReturnPlan => ({
  ...plan,
  skipProvider: true,
  recordsSentCard: true,
});

/** reconcileOutstandingRefundClaims: a non-gateway completion is the merchant settling an indeterminate gateway refund. */
function reconcileClaims(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    refundKey: string;
    refundMethod: string;
    userId: string;
    now: number;
    /** the merchant says they saw this card refund at the payment company: a later "failed" is raised to a person */
    seenAtProvider?: boolean;
  }
): string[] {
  const claims = new Map<string, { paymentId: string; provider: string | null; amount: unknown }>();
  const closed = new Set<string>();
  for (const e of refundEvents(db, a.storeId, a.orderId, a.refundKey, [
    REFUND_CLAIM_EVENT,
    REFUND_EXECUTED_EVENT,
    REFUND_RELEASED_EVENT,
    REFUND_RECONCILED_EVENT,
  ])) {
    const id = e.d.claimId;
    if (typeof id !== 'string') continue;
    if (e.type === REFUND_CLAIM_EVENT)
      claims.set(id, { paymentId: e.paymentId, provider: e.provider, amount: e.d.amount });
    else closed.add(id);
  }
  const open = [...claims].filter(([id]) => !closed.has(id));
  for (const [claimId, c] of open)
    addPaymentEvent(db, {
      storeId: a.storeId,
      paymentId: c.paymentId,
      orderId: a.orderId,
      eventType: REFUND_RECONCILED_EVENT,
      provider: c.provider,
      details: {
        reason: 'reconciled_by_merchant',
        claimId,
        amount: typeof c.amount === 'number' ? c.amount : null,
        refundKey: a.refundKey,
        refundMethod: a.refundMethod,
        reconciledBy: a.userId ?? null,
        ...(a.seenAtProvider ? { seenAtProvider: true } : {}),
      },
      now: a.now,
    });
  return open.map(([id]) => id);
}

// ---------------------------------------------------------------- complete: the plan

export interface PartialAllocation {
  cashCredit: number;
  returnedLineCount: number;
  allLinesNowReturned: boolean;
  walletShare: number;
  gatewayShare: number;
}
export interface ReturnPlan {
  returnId: string;
  orderId: string | null;
  customerId: string;
  type: string;
  isInventoryRestoring: boolean;
  isFullReturn: boolean;
  isGatewayRefund: boolean;
  partial: PartialAllocation | null;
  tierLines: ReturnLineAdjustment[];
  tierTotal: number;
  /** what the completion row records as `refund_amount` when known (the partial allocation) */
  allocatedAmount: number | null;
  /** store credit that lands in the wallet (null: wallet off / not applicable) */
  walletCreditAmount: number | null;
  walletShare: number;
  /** every line back, paid outside the wallet: the part of the goods' share the wallet gets back first (null: not this case) */
  walletBack: number | null;
  skipProvider: boolean;
  items: Array<{ orderItemId: string; quantity: number }>;
  /** order items whose goods the merchant chose NOT to put back on the shelf (STORE-QA-76): no stock move, no inventory GL reversal */
  noRestockItemIds: string[];
  /** open (unreleased) refund claims for `return:<id>`: a gateway refund of this return may already have gone out */
  outstandingClaims: string[];
  /** "record only" after the card was sent the money: this completion records that card refund, and nothing else moves */
  recordsSentCard?: boolean;
}

function allocateThisReturn(
  db: SyncSql,
  storeId: string,
  returnId: string,
  orderId: string,
  lines: AllocationLine[],
  items: Array<{ orderItemId: string; quantity: number }>,
  thisAdjustment: number
): PartialAllocation {
  const { prevQty, prevAdjustment } = priorReversed(db, storeId, orderId, returnId);
  const order = orderMoney(db, storeId, orderId);
  const base = {
    subtotal: order?.subtotal ?? 0,
    discount: order?.discount ?? 0,
    // A pairing discount is recovered from returns before any money goes back (return-allocation.ts).
    bogoDiscount: freeUnitDiscount(lines, order?.discount ?? 0),
    tax: order?.goodsTax ?? 0,
    taxIncludedInPrice: order?.taxIncludedInPrice ?? false,
  };
  const alloc = allocatePartialReturn({
    ...base,
    lines,
    prevQty,
    requested: items.map(i => ({ orderItemId: i.orderItemId, quantity: i.quantity })),
    prevAdjustment,
    thisAdjustment,
  });
  const thisQty = new Map<string, number>();
  for (const { line, qty } of alloc.returnedLines)
    thisQty.set(line.id, (thisQty.get(line.id) ?? 0) + qty);
  let split = { walletShare: 0, gatewayShare: alloc.cashCredit };
  if ((order?.walletAmount ?? 0) > 0) {
    const prior = allocatePartialReturn({
      ...base,
      lines,
      prevQty: new Map(),
      requested: [...prevQty].map(([orderItemId, quantity]) => ({ orderItemId, quantity })),
      thisAdjustment: prevAdjustment,
    });
    split = splitByPaymentMix({
      cashCredit: alloc.cashCredit,
      prevCash: prior.cashCredit,
      total: order?.total ?? 0,
      walletAmount: order?.walletAmount ?? 0,
    });
  }
  return {
    ...split,
    cashCredit: alloc.cashCredit,
    returnedLineCount: alloc.returnedLines.length,
    allLinesNowReturned: lines.every(
      l => (prevQty.get(l.id) ?? 0) + (thisQty.get(l.id) ?? 0) >= l.quantity
    ),
  };
}

function computeStoreCreditAmount(
  db: SyncSql,
  storeId: string,
  returnId: string,
  orderId: string,
  lines: AllocationLine[],
  items: Array<{ orderItemId: string; quantity: number }>,
  isFullReturn: boolean,
  thisAdjustment: number,
  /** a full return only (D8): the delivery fee goes back with the goods, or the shop keeps it */
  includeShipping: boolean,
  /**
   * No explicit choice was made: the credit is what it was before the choice existed, the whole order tax with the shipping (an
   * order with a COD fee also gets that fee's VAT back, as it always did; changing that default is a money decision of its own).
   */
  legacyDefault = false
): { amount: number; share: number } {
  const { prevQty, prevAdjustment } = priorReversed(db, storeId, orderId, returnId);
  const order = orderMoney(db, storeId, orderId);
  const alloc = allocatePartialReturn({
    subtotal: order?.subtotal ?? 0,
    discount: order?.discount ?? 0,
    // every line back with the shipping gives the shipping back too, so its VAT goes with it; a kept shipping keeps its VAT.
    // An explicit choice: the goods' VAT plus the VAT of the shipping alone when it goes back (the COD fee's VAT stays with the shop).
    tax:
      isFullReturn && includeShipping && legacyDefault
        ? (order?.tax ?? 0)
        : (order?.goodsTax ?? 0) +
          (isFullReturn && includeShipping ? (order?.shippingVat ?? 0) : 0),
    taxIncludedInPrice: order?.taxIncludedInPrice ?? false,
    lines,
    prevQty,
    requested: items.map(i => ({ orderItemId: i.orderItemId, quantity: i.quantity })),
    prevAdjustment,
    thisAdjustment,
  });
  if (!isFullReturn) return { amount: alloc.cashCredit, share: alloc.cashCredit };
  // `share` = what this return gives back in all (goods, and the delivery when it goes back); the wallet spend is part of it
  const share = alloc.cashCredit + (includeShipping ? (order?.shipping ?? 0) : 0);
  return { amount: Math.max(0, share - (order?.walletAmount ?? 0)), share };
}

/** What the merchant chose for the delivery fee on a refund of the whole order (AHMAD-LIST-D1-D10 D8). */
export type DeliveryFeeChoice = 'returned' | 'kept';

/** `undefined` = no choice made (the method's own default applies); anything else than the two words is refused. */
function deliveryFeeOf(v: unknown): DeliveryFeeChoice | undefined {
  if (v === undefined || v === null) return undefined;
  if (v === 'returned' || v === 'kept') return v;
  throw new MoneyError('BAD_ARGS', "deliveryFee must be 'returned' or 'kept'", 400);
}

/** The decisions `ReturnService.complete` makes before and after the provider call, from the DO's own rows. */
function planReturn(
  db: SyncSql,
  storeId: string,
  ret: Row,
  refundMethod: string,
  overrides: Overrides,
  walletFeature: boolean,
  /** a quote: the lines of a return that does not exist yet, in the shape of its rows */
  asked?: Row[],
  /** D8: the merchant's choice for the delivery fee of a refund of every line (not the provider, not a partial return) */
  deliveryFee?: DeliveryFeeChoice
): ReturnPlan {
  const returnId = ret.id as string;
  const orderId = (ret.order_id as string | null) ?? null;
  const type = ret.type as string;
  const items = (asked ?? returnItems(db, returnId)).map(r => ({
    id: r.id as string,
    orderItemId: r.order_item_id as string,
    quantity: num(r.quantity),
    productName: r.product_name as string,
    noRestock: r.condition === NO_RESTOCK_CONDITION,
  }));
  const isInventoryRestoring = type === 'return' || type === 'refund';
  const isGatewayRefund = GATEWAY_REFUND_METHODS.includes(refundMethod);
  // RETURN-FEE-PRESELECT-1216: a card (provider) refund always sends the delivery fee back with the goods; "kept" is refused, never ignored
  if (isGatewayRefund && deliveryFee === 'kept')
    throw new MoneyError(
      'DELIVERY_FEE_RETURNED_FOR_CARD',
      'A refund to the original payment method always returns the delivery fee.',
      400
    );
  // a guest has no wallet to credit: store credit cannot be the refund method (cash / bank / manual / the gateway can)
  if (isGuestReturnCustomer(ret.customer_id) && refundMethod === 'store_credit')
    throw new MoneyError(
      'GUEST_STORE_CREDIT',
      'This order was placed as a guest and has no wallet, so it cannot be refunded as store credit. Choose cash, bank transfer or the original payment.',
      409
    );

  let isFullReturn = false;
  let lines: OrderLine[] = [];
  if (orderId) {
    lines = orderLines(db, storeId, orderId);
    const returned = new Map<string, number>();
    for (const it of items)
      returned.set(it.orderItemId, (returned.get(it.orderItemId) ?? 0) + it.quantity);
    isFullReturn = lines.length > 0 && lines.every(l => (returned.get(l.id) ?? 0) >= l.quantity);
  }
  const allocLines: AllocationLine[] = lines.map(l => ({
    id: l.id,
    quantity: l.quantity,
    price: l.price,
    priceSource: l.priceSource,
    discountShare: l.discountShare,
  }));

  // a whole-order return runs the whole-order reversal (every unit back, the full inventory GL reversal): it cannot honour a
  // per-line "do not restock", so the merchant is told before any money moves (STORE-QA-76)
  if (isFullReturn && items.some(i => i.noRestock))
    throw new MoneyError(
      'FULL_RETURN_RESTOCK_ALL',
      'A return of every line restocks every line. Leave one unit out of the return, or restock all lines.',
      409
    );

  // An EXCHANGE must never move money (see ReturnService.complete).
  if (isGatewayRefund && type === 'exchange')
    throw new MoneyError(
      'EXCHANGE_CANNOT_REFUND_TO_GATEWAY',
      'An exchange swaps goods and does not refund the customer. Choose store credit or another method, or complete it as a return.',
      400
    );

  let partial: PartialAllocation | null = null;
  let tier: { lines: ReturnLineAdjustment[]; total: number } = { lines: [], total: 0 };
  if (Object.keys(overrides).length > 0 && (!isInventoryRestoring || isFullReturn))
    throw new MoneyError(
      'OVERRIDE_NOT_APPLICABLE',
      'Refund overrides apply to a partial return only; this return has no tier adjustment to override.',
      400
    );
  if (isInventoryRestoring && orderId && !isFullReturn) {
    tier = computeLineAdjustments(db, storeId, returnId, orderId, lines, items, overrides);
    partial = allocateThisReturn(db, storeId, returnId, orderId, allocLines, items, tier.total);
    if (partial.returnedLineCount === 0)
      throw new MoneyError(
        'PARTIAL_REFUND_NOTHING_TO_REFUND',
        'This partial return resolves to a zero refund — every claimed line is already covered by an earlier completed return.',
        400
      );
  }
  const walletShare = isGatewayRefund && partial ? partial.walletShare : 0;
  const skipProvider = isGatewayRefund && partial !== null && partial.gatewayShare === 0;

  // D8: does the delivery fee go back with the goods? Only a refund of every line, paid outside the provider, has the choice (a
  // provider refund sends what was paid; a partial return never refunds shipping). No choice made = what each method did before:
  // credit in the customer wallet gives it back, cash / bank / record only / credit the merchant keeps leave it with the shop.
  const feeReturned =
    deliveryFee !== undefined
      ? deliveryFee === 'returned'
      : refundMethod === 'store_credit' && walletFeature;
  let walletCreditAmount: number | null = null;
  // the explicit delivery fee choice caps what of the checkout wallet spend goes back with the credit (see below)
  let keptCap: number | null = null;
  if (refundMethod === 'store_credit' && isInventoryRestoring && orderId && walletFeature) {
    const credit = computeStoreCreditAmount(
      db,
      storeId,
      returnId,
      orderId,
      allocLines,
      items,
      isFullReturn,
      tier.total,
      feeReturned,
      deliveryFee === undefined // no explicit choice: the credit stays what it was
    );
    walletCreditAmount = credit.amount;
    // an explicit choice ALWAYS caps the wallet give-back at what this return is worth: kept = the goods' share, returned = the
    // goods' share plus the delivery (never an open cap, whatever the checkout wallet spend was). No choice keeps the old default.
    if (isFullReturn && deliveryFee !== undefined) keptCap = credit.share;
    if (!isFullReturn && walletCreditAmount <= 0)
      throw new MoneyError(
        'PARTIAL_REFUND_NOTHING_TO_REFUND',
        'This partial return resolves to a zero refund — every claimed line is already covered by an earlier completed return.',
        400
      );
  }
  // Every line back, paid outside the provider and the wallet (cash, bank, record only, credit the merchant keeps): the goods'
  // share of what was paid, as a partial return records it. The estimate on the row is the line value before the order discount
  // and before a tax added on top, so it is never what the customer is owed. What the order took from the customer wallet goes
  // back there first and only the rest is paid outside it: together they are the goods' share, never more.
  const goodsShare =
    isInventoryRestoring &&
    orderId &&
    isFullReturn &&
    !isGatewayRefund &&
    walletCreditAmount === null
      ? allocateThisReturn(db, storeId, returnId, orderId, allocLines, items, 0).cashCredit +
        // the shipping and its own VAT: the same calculation the credit note uses to state it (delivery-fee.ts)
        (feeReturned ? (orderMoney(db, storeId, orderId)?.deliveryFee ?? 0) : 0)
      : null;
  const walletBack =
    goodsShare !== null && orderId
      ? Math.min(goodsShare, walletSpendLeft(db, storeId, orderId))
      : keptCap !== null && orderId
        ? Math.min(keptCap, walletSpendLeft(db, storeId, orderId))
        : null;
  return {
    returnId,
    orderId,
    customerId: ret.customer_id as string,
    type,
    isInventoryRestoring,
    isFullReturn,
    isGatewayRefund,
    partial,
    tierLines: tier.lines,
    tierTotal: tier.total,
    allocatedAmount: partial
      ? partial.cashCredit
      : goodsShare !== null
        ? goodsShare - (walletBack ?? 0)
        : null,
    walletCreditAmount,
    walletShare,
    walletBack,
    skipProvider,
    items: items.map(i => ({ orderItemId: i.orderItemId, quantity: i.quantity })),
    noRestockItemIds: items.filter(i => i.noRestock).map(i => i.orderItemId),
    outstandingClaims: orderId ? outstandingClaims(db, storeId, orderId, `return:${returnId}`) : [],
  };
}

/** Where the money of one refund goes: `outside` = card, cash, bank or credit the merchant keeps; `wallet` = the customer wallet. */
interface RefundFigure {
  outside: number;
  wallet: number;
}
/** What completing a return pays back per way of paying back; null = that way is refused for this return. */
export interface RefundFigures {
  original: RefundFigure | null;
  outside: RefundFigure | null;
  storeCredit: RefundFigure | null;
}

type FigureOptions = {
  overrides: Overrides;
  walletFeature: boolean;
  asked?: Row[];
  deliveryFee?: DeliveryFeeChoice;
};

/** What completing a return with `method` pays back: read from the plan the completion itself runs, so it cannot differ. */
function refundFigure(
  db: SyncSql,
  storeId: string,
  ret: Row,
  o: FigureOptions,
  method: string
): RefundFigure | null {
  let plan: ReturnPlan;
  try {
    plan = planReturn(
      db,
      storeId,
      ret,
      method,
      o.overrides,
      o.walletFeature,
      o.asked,
      // a card refund always returns the delivery fee: its figure ignores a `kept` choice (the claim refuses it, see planReturn)
      o.deliveryFee === 'kept' && GATEWAY_REFUND_METHODS.includes(method)
        ? 'returned'
        : o.deliveryFee
    );
  } catch (e) {
    if (e instanceof MoneyError) return null;
    throw e;
  }
  if (plan.partial && plan.isGatewayRefund)
    return { outside: plan.partial.gatewayShare, wallet: plan.partial.walletShare };
  // every line through the provider, or as credit in the wallet: the whole order goes back, so the wallet also gets what it paid
  const giveBack = (afterPaying: number): number =>
    plan.isFullReturn && plan.isInventoryRestoring && plan.orderId
      ? Math.max(
          0,
          Math.min(
            walletSpendLeft(db, storeId, plan.orderId),
            availableToRefund(db, storeId, plan.orderId) - afterPaying
          )
        )
      : 0;
  if (plan.isGatewayRefund) {
    if (!plan.orderId) return null;
    const card = db.all(
      `SELECT p.id, p.amount - COALESCE(p.refunded_amount, 0) AS n FROM payments p JOIN orders o ON o.id = p.order_id
        WHERE o.store_id = ?1 AND p.order_id = ?2 AND p.status IN ('completed', 'partially_refunded') AND p.transaction_id IS NOT NULL
        ORDER BY p.created_at DESC LIMIT 1`,
      [storeId, plan.orderId]
    )[0];
    const onCard = card ? num(card.n) - heldBack(db, storeId, plan.orderId, card.id as string) : 0;
    const outside = Math.max(0, Math.min(onCard, availableToRefund(db, storeId, plan.orderId)));
    return { outside, wallet: giveBack(outside) };
  }
  if (plan.walletCreditAmount !== null)
    return {
      outside: 0,
      // a kept delivery fee: the completion gives back at most the goods' share of the wallet spend (`walletUpTo`), the same here
      wallet:
        plan.walletCreditAmount +
        (plan.walletBack !== null && plan.orderId
          ? Math.max(
              0,
              Math.min(
                plan.walletBack,
                refundableBalance(db, storeId, plan.orderId).refundable - plan.walletCreditAmount
              )
            )
          : giveBack(plan.walletCreditAmount)),
    };
  return {
    outside: plan.allocatedAmount ?? num(ret.refund_amount),
    wallet: plan.walletBack ?? 0,
  };
}

/** The figures the refund dialogs show, one per way of paying back. */
function refundFigures(db: SyncSql, storeId: string, ret: Row, o: FigureOptions): RefundFigures {
  return {
    original: refundFigure(db, storeId, ret, o, 'original'),
    outside: refundFigure(db, storeId, ret, o, 'manual'),
    storeCredit: refundFigure(db, storeId, ret, o, 'store_credit'),
  };
}

/** One return as every screen and message shows it: `outside` + `wallet` is what the customer gets back in all. */
export interface ReturnMoney extends RefundFigure {
  completed: boolean;
  method: string | null;
  /** this one return took back every unit of the order */
  everyLine: boolean;
}

/**
 * Read-only: the money of these returns, or of all the completed returns of one order. Completed: what was recorded, never
 * calculated again. Still open: what it pays back outside the card (no method is chosen yet), from the plan the completion runs.
 * Rejected or cancelled: nothing. `refund_amount` alone is not this figure: it holds the wallet part of a partial card refund, but
 * not the checkout wallet spend that a return of every line gives back.
 */
export function returnMoney(
  db: SyncSql,
  a: { storeId: string; returnIds?: string[]; orderId?: string }
): { returns: Record<string, ReturnMoney>; orderWalletBack: number } {
  const ids =
    a.returnIds ??
    db
      .all(
        `SELECT id FROM returns WHERE store_id = ?1 AND order_id = ?2 AND status = 'completed'`,
        [a.storeId, sid(a.orderId, 'orderId')]
      )
      .map(r => r.id as string);
  const returns: Record<string, ReturnMoney> = {};
  for (const returnId of ids) {
    const ret = db.all('SELECT * FROM returns WHERE id = ?1 AND store_id = ?2', [
      sid(returnId, 'returnId'),
      a.storeId,
    ])[0];
    if (ret) returns[returnId] = moneyOfReturn(db, a.storeId, ret); // another store's id is simply absent
  }
  return {
    returns,
    orderWalletBack: a.orderId
      ? walletGiven(db, a.storeId, a.orderId).reduce((t, r) => t + num(r.amount), 0)
      : 0,
  };
}

function walletGiven(db: SyncSql, storeId: string, orderId: string | null): Row[] {
  return db.all(
    `SELECT type, amount, return_id, idempotency_key AS k FROM wallet_transactions
      WHERE store_id = ?1 AND order_id = ?2 AND amount > 0 AND type IN ('refund_credit', 'order_payment_reversal')`,
    [storeId, orderId]
  );
}

function moneyOfReturn(db: SyncSql, storeId: string, ret: Row): ReturnMoney {
  const returnId = ret.id as string;
  const orderId = (ret.order_id as string | null) ?? null;
  const taken = new Map<string, number>();
  for (const i of returnItems(db, returnId)) {
    const line = i.order_item_id as string;
    taken.set(line, (taken.get(line) ?? 0) + num(i.quantity));
  }
  const lines = orderId ? orderLines(db, storeId, orderId) : [];
  const head = {
    completed: ret.status === 'completed',
    method: (ret.refund_method as string | null) ?? null,
    everyLine:
      ret.type !== 'exchange' &&
      lines.length > 0 &&
      lines.every(l => (taken.get(l.id) ?? 0) >= l.quantity),
  };
  const recorded = num(ret.refund_amount);
  if (ret.status === 'rejected' || ret.status === 'cancelled')
    return { ...head, outside: 0, wallet: 0 };
  if (!head.completed) {
    const o = { overrides: {}, walletFeature: false };
    const open = refundFigure(db, storeId, ret, o, 'manual');
    return { ...head, ...(open ?? { outside: recorded, wallet: 0 }) };
  }
  const rows = walletGiven(db, storeId, orderId);
  const sum = (of: Row[]) => of.reduce((t, r) => t + num(r.amount), 0);
  // inside `refund_amount`: store credit in the wallet, the wallet share of a partial card refund
  const keys = [`return-credit:${returnId}`, `${RETURN_WALLET_SHARE_KEY_PREFIX}${returnId}`];
  const credit = sum(
    rows.filter(
      r => r.type === 'refund_credit' && (r.return_id === returnId || keys.includes(String(r.k)))
    )
  );
  // on top of it: the checkout spend given back by this return. When the provider refund ran the whole-order effects, and on older
  // returns, the give-back names no return: it is the order's first one
  const own = rows.filter(r => r.type === 'order_payment_reversal' && r.return_id === returnId);
  const first = rows.filter(
    r => r.return_id === null && r.k === `order-payment-reversal:${orderId}`
  );
  // the partial card return that empties the card: the provider refund gave its wallet share back as that same first give-back
  if (!head.everyLine && credit === 0 && isGatewayRefundMethod(head.method)) {
    const sent = sentToGateway(db, storeId, orderId, returnId);
    if (sent !== null && sent < recorded)
      return { ...head, outside: sent, wallet: Math.min(recorded - sent, sum(first)) };
  }
  const giveBack = own.length > 0 ? sum(own) : head.everyLine ? sum(first) : 0;
  return { ...head, outside: Math.max(0, recorded - credit), wallet: credit + giveBack };
}

/** Read-only: the figures of an existing return (the Returns screen's refund step). */
export function returnFigures(
  db: SyncSql,
  a: {
    storeId: string;
    returnId: string;
    refundOverrides?: unknown;
    walletFeature?: boolean;
    deliveryFee?: unknown;
  }
): RefundFigures & { sentToCard?: number; recordWallet?: number; recordFrom?: number } {
  const ret = loadReturn(db, a.storeId, sid(a.returnId, 'returnId'));
  const figures = refundFigures(db, a.storeId, ret, {
    overrides: overridesOf(a.refundOverrides),
    walletFeature: a.walletFeature === true,
    deliveryFee: deliveryFeeOf(a.deliveryFee),
  });
  // what "record only" would record: what the card was sent, when this return still holds such a claim
  const orderId = ret.order_id as string | null;
  const sent = sentToGateway(db, a.storeId, orderId, a.returnId);
  if (sent === null || !orderId || ret.status === 'completed') return figures;
  const open = outstandingClaims(db, a.storeId, orderId, `return:${a.returnId}`);
  const from = recordableFrom(db, a.storeId, orderId, open, Date.now());
  if (from !== null) return { ...figures, recordFrom: from };
  const recordWallet = Math.max(
    0,
    Math.min(
      figures.original?.wallet ?? 0,
      walletSpendLeft(db, a.storeId, orderId),
      availableToRefund(db, a.storeId, orderId)
    )
  );
  return { ...figures, sentToCard: sent, recordWallet };
}

function overridesOf(v: unknown): Overrides {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v))
    throw new MoneyError('BAD_ARGS', 'refundOverrides', 400);
  const out: Overrides = {};
  for (const [k, o] of Object.entries(v as Record<string, unknown>)) {
    const x = o as { amountMinor?: unknown; reason?: unknown };
    if (typeof x?.amountMinor !== 'number' || typeof x?.reason !== 'string')
      throw new MoneyError('BAD_ARGS', 'refundOverrides', 400);
    out[k] = { amountMinor: x.amountMinor, reason: x.reason };
  }
  return out;
}

export interface ReturnClaimArgs {
  storeId: string;
  returnId: string;
  refundMethod: string;
  refundOverrides?: Overrides;
  /** the platform `customer_wallet` feature, resolved by the caller */
  walletFeature?: boolean;
  /** D8: 'returned' | 'kept' for a refund of every line paid outside the provider; absent = the method's own default */
  deliveryFee?: DeliveryFeeChoice;
  /** "record only" of a card refund already sent: the merchant says they saw it at the payment company */
  seenAtProvider?: boolean;
  now?: number;
}

/** Start of `ReturnService.complete`: status gate, order busy gate, the atomic claim, and the plan. A refusal rolls the claim back. */
export function claimReturn(db: SyncSql, a: ReturnClaimArgs): ReturnPlan {
  const now = a.now ?? Date.now();
  const method = sid(a.refundMethod, 'refundMethod');
  return db.transactionSync(() => {
    const ret = loadReturn(db, a.storeId, sid(a.returnId, 'returnId'));
    if (ret.status !== 'received' && ret.status !== 'inspecting')
      throw new MoneyError('INVALID_STATUS', 'Return must be received before completing', 400);
    if (ret.order_id) assertOrderNotBusy(db, a.storeId, ret.order_id as string, a.returnId);
    const sent = sentByCard(
      db,
      { storeId: a.storeId, refundMethod: method, returnId: a.returnId, now },
      ret.order_id
    );
    // while a card refund of this return is unanswered or unrecorded, no other way of paying it is accepted
    if (method !== 'manual') {
      const card = sentByCard(
        db,
        { storeId: a.storeId, refundMethod: 'manual', returnId: a.returnId, now },
        ret.order_id
      );
      // a call still running keeps its own answer below (the return is being completed)
      if (card && (!card.running || ret.refunded_at === null))
        throw new MoneyError(
          'REFUND_AWAITING_RECORD',
          'A refund for this return was already sent to the payment company, so it cannot be paid another way. Complete it with "Already refunded — record only" when that option appears.',
          409
        );
    }
    // the dialog offered to record a card refund that was given back since: an ordinary completion would record a payout nobody
    // made. Asked first: it says why, where the two refusals below would only say the return or the order is closed
    if (!sent && a.seenAtProvider)
      throw new MoneyError(
        'RECORD_ONLY_STALE',
        'The card refund is no longer waiting to be recorded. Refresh, then choose how to refund.',
        409
      );
    // a card refund already sent keeps the claim, and may have closed the order: recording it is the one way left
    if (!sent && ret.order_id) assertOrderNotRefunded(db, a.storeId, ret.order_id as string);
    // ATOMIC CLAIM: `refunded_at` null -> now, exactly one caller wins (a double click is a 409, never a second refund)
    if (sent ? sent.running : ret.refunded_at !== null && ret.refunded_at !== undefined)
      throw new MoneyError(
        'RETURN_ALREADY_COMPLETING',
        'This return is already being completed. Refresh before retrying.',
        409
      );
    if (sent?.from)
      throw new MoneyError(
        'REFUND_RECORD_TOO_EARLY',
        'The payment company has not answered about this refund yet. Do not pay the customer another way. It can be recorded 3 days after it was sent.',
        409
      );
    // a new money rule: the card may or may not have been paid, so a person says they saw it before it is recorded
    if (sent && a.seenAtProvider !== true)
      throw new MoneyError(
        'REFUND_NOT_CONFIRMED',
        'Check at the payment company that this refund went through, then confirm it to record it.',
        409
      );
    const planned = planReturn(
      db,
      a.storeId,
      ret,
      sent ? 'original' : method,
      overridesOf(a.refundOverrides),
      a.walletFeature === true,
      undefined,
      sent ? undefined : deliveryFeeOf(a.deliveryFee)
    );
    const plan = sent ? asRecorded(planned) : planned;
    // #624: what THIS return pays out outside the provider must fit the order's one refundable balance (the provider leg is
    // capped by beginRefund). Early refusal for the merchant; finishReturn re-checks in its own section.
    if (plan.orderId)
      assertRefundable(db, a.storeId, plan.orderId, nonProviderPayout(plan, method, ret));
    db.run(
      `UPDATE returns SET refunded_at = ?1, updated_at = ?1 WHERE id = ?2 AND store_id = ?3 AND refunded_at IS NULL`,
      [now, a.returnId, a.storeId]
    );
    return plan;
  });
}

/** A return cannot pay out again on an order that is already refunded in full (#624). */
function assertOrderNotRefunded(db: SyncSql, storeId: string, orderId: string): void {
  const o = db.all('SELECT status FROM orders WHERE id = ?1 AND store_id = ?2', [
    orderId,
    storeId,
  ])[0];
  if (o?.status === 'refunded')
    throw new MoneyError(
      'ORDER_ALREADY_REFUNDED',
      'This order is already refunded in full, so this return cannot refund the customer again.',
      409
    );
}

/** The money a return completion pays out through the DO itself (store credit, a cash/bank/manual payout, a wallet share). */
function nonProviderPayout(plan: ReturnPlan, method: string, ret: Row): number {
  if (plan.isGatewayRefund) return plan.recordsSentCard ? 0 : plan.walletShare;
  const walletBack = plan.walletBack ?? 0;
  if (method === 'store_credit')
    return plan.isInventoryRestoring
      ? (plan.walletCreditAmount ?? plan.allocatedAmount ?? num(ret.refund_amount)) + walletBack
      : 0;
  if ((MANUAL_RETURN_METHODS as readonly string[]).includes(method))
    return (plan.allocatedAmount ?? num(ret.refund_amount)) + walletBack;
  return 0;
}

/** `complete()`'s catch: release the claim, only while the return is still un-completed. */
export function releaseReturn(
  db: SyncSql,
  a: { storeId: string; returnId: string }
): { released: boolean } {
  return {
    released:
      db.run(
        `UPDATE returns SET refunded_at = NULL WHERE id = ?1 AND store_id = ?2 AND status IN ('received', 'inspecting')`,
        [sid(a.returnId, 'returnId'), a.storeId]
      ).changes > 0,
  };
}

export interface ReturnFinishArgs extends ReturnClaimArgs {
  userId: string;
  /** a full gateway completion: the amount the gateway was sent when it was explicit (a remaining balance); absent = keep the estimate */
  gatewayAmount?: number;
  /** PaymentService.refund already ran the whole-order effects itself (its own answer, never re-derived) */
  gatewayRanFullEffects?: boolean;
  /** the claim step answered "record the card refund already sent" */
  recordingSent?: boolean;
}

/** End of `ReturnService.complete`: the completion row, tier items, wallet credits and the stock effects, in one section. */
export function finishReturn(
  db: SyncSql,
  a: ReturnFinishArgs
): {
  returnId: string;
  replayed: boolean;
  refundAmount: number;
  tierCarryWaived: number;
  walletCredited: number;
  walletShareCredited: number;
  /** recording a sent card refund: the order was already reversed, so the Worker runs no whole-order effects */
  alreadyReversed?: boolean;
} {
  const now = a.now ?? Date.now();
  const method = sid(a.refundMethod, 'refundMethod');
  return db.transactionSync(() => {
    const ret = loadReturn(db, a.storeId, sid(a.returnId, 'returnId'));
    if (ret.status === 'completed')
      return {
        returnId: a.returnId,
        replayed: true,
        refundAmount: num(ret.refund_amount),
        tierCarryWaived: 0,
        walletCredited: 0,
        walletShareCredited: 0,
      };
    if (ret.status !== 'received' && ret.status !== 'inspecting')
      throw new MoneyError('INVALID_STATUS', 'Return must be received before completing', 400);
    const sent = sentByCard(
      db,
      { storeId: a.storeId, refundMethod: method, returnId: a.returnId, now },
      ret.order_id
    );
    // the claim was given back between the two steps: nothing was paid, so nothing is recorded as paid
    if (a.recordingSent && !sent)
      throw new MoneyError(
        'CARD_REFUND_RELEASED',
        'CARD_REFUND_RELEASED: the card refund of this return did not go out. Refresh and try again.',
        409
      );
    // what the return is recorded as paid by: "record only" of money the card was sent is a card refund
    const paidBy = sent ? 'original' : method;
    const planned = planReturn(
      db,
      a.storeId,
      ret,
      paidBy,
      overridesOf(a.refundOverrides),
      a.walletFeature === true,
      undefined,
      sent ? undefined : deliveryFeeOf(a.deliveryFee)
    );
    const plan = sent ? asRecorded(planned) : planned;
    // the refund that closed the order already ran its whole-order effects
    const reversed =
      a.gatewayRanFullEffects ||
      (!!sent &&
        !!plan.orderId &&
        db.all(
          `SELECT 1 AS x FROM orders WHERE id = ?1 AND store_id = ?2 AND status = 'refunded'`,
          [plan.orderId, a.storeId]
        ).length > 0);
    const before = plan.orderId ? refundableBalance(db, a.storeId, plan.orderId) : null;
    // what the customer is owed: the partial allocation, else (full gateway) what the gateway was sent, else the estimate stays
    // (an implicit "whole payment" refund is capped by the order's balance, so what was sent is read from its claim).
    // A card refund recorded by hand: what was sent, never the calculation.
    const refundAmount =
      sent?.amount ??
      plan.allocatedAmount ??
      (plan.isGatewayRefund
        ? (a.gatewayAmount ?? sentToGateway(db, a.storeId, plan.orderId, a.returnId))
        : null);
    const finalAmount = plan.walletCreditAmount ?? refundAmount ?? num(ret.refund_amount);
    db.run(
      `UPDATE returns SET status = 'completed', refund_method = ?1, refunded_at = ?2, refund_amount = ?3, updated_at = ?2
        WHERE id = ?4 AND store_id = ?5`,
      [paidBy, now, finalAmount, a.returnId, a.storeId]
    );
    // a completion by hand settles any open claim of an earlier gateway attempt (PROVIDER_REFUND_INDETERMINATE recovery)
    if ((sent || !plan.isGatewayRefund) && plan.orderId)
      reconcileClaims(db, {
        storeId: a.storeId,
        orderId: plan.orderId,
        refundKey: `return:${a.returnId}`,
        refundMethod: method,
        userId: a.userId,
        now,
        seenAtProvider: !!sent,
      });
    // B2B Task 8b: what each item's refund was reduced by (and any override, with who and why)
    for (const l of plan.tierLines)
      db.run(
        `UPDATE return_items SET tier_adjustment = ?1, tier_carry = ?2, adjustment_overridden = ?3,
                adjustment_override_reason = ?4, adjustment_override_by = ?5 WHERE id = ?6`,
        [
          l.adjustment,
          l.carryDelta,
          l.overridden ? 1 : 0,
          l.overrideReason,
          l.overridden ? a.userId : null,
          l.returnItemId,
        ]
      );

    // the stock effects first (the refund ceiling reads the wallet ledger), then the money legs
    if (plan.isInventoryRestoring && plan.orderId && !reversed) {
      if (plan.isFullReturn)
        reverseOrderEffects(db, {
          storeId: a.storeId,
          orderId: plan.orderId,
          walletUpTo: plan.walletBack ?? undefined,
          returnId: a.returnId,
          now,
        });
      else {
        refundOrder(db, {
          storeId: a.storeId,
          orderId: plan.orderId,
          lines: plan.items,
          refundKey: a.returnId,
          external: true,
          skipRestock: new Set(plan.noRestockItemIds),
          // REFUND-LIKE-SHOPIFY-1221: the loyalty clawback follows the money this return pays back, not the lines' gross value
          loyaltyAmount:
            (plan.walletCreditAmount ?? plan.allocatedAmount ?? 0) > 0
              ? (plan.walletCreditAmount ?? plan.allocatedAmount ?? undefined)
              : undefined,
          now,
        });
        // arm THIS return for the stuck-reversal sweep (OrderService.applyRefundEffects' partial arm)
        db.run(
          'UPDATE returns SET reversal_requested_at = ?1, reversal_applied_at = NULL WHERE id = ?2 AND store_id = ?3',
          [now, a.returnId, a.storeId]
        );
      }
    }
    let walletCredited = 0;
    let walletShareCredited = 0;
    if (plan.walletCreditAmount !== null && plan.walletCreditAmount > 0 && plan.orderId) {
      applyWalletEntry(db, {
        storeId: a.storeId,
        customerId: plan.customerId,
        amount: plan.walletCreditAmount,
        type: 'refund_credit',
        idempotencyKey: `return-credit:${a.returnId}`,
        orderId: plan.orderId,
        returnId: a.returnId,
        now,
      });
      walletCredited = plan.walletCreditAmount;
    }
    // the gateway already paid its leg (an external fact, never refused): the wallet share is capped at what is left
    // recording a sent card refund gives its wallet share back in this same step, never more than the wallet still holds of it
    const walletPlanned =
      sent && plan.orderId
        ? Math.max(0, Math.min(plan.walletShare, walletSpendLeft(db, a.storeId, plan.orderId)))
        : plan.walletShare;
    const walletShare =
      walletPlanned > 0 && plan.orderId
        ? Math.max(0, Math.min(walletPlanned, availableToRefund(db, a.storeId, plan.orderId)))
        : 0;
    if (plan.orderId && walletShare < walletPlanned)
      recordTrimmedCredit(db, {
        storeId: a.storeId,
        orderId: plan.orderId,
        planned: walletPlanned,
        credited: walletShare,
        source: 'return_wallet_share',
        now,
      });
    if (walletShare > 0 && plan.orderId) {
      applyWalletEntry(db, {
        storeId: a.storeId,
        customerId: plan.customerId,
        amount: walletShare,
        type: 'refund_credit',
        idempotencyKey: `${RETURN_WALLET_SHARE_KEY_PREFIX}${a.returnId}`,
        orderId: plan.orderId,
        returnId: a.returnId,
        now,
      });
      walletShareCredited = walletShare;
    }
    // a recorded card refund with a wallet share is worth both, as the completion that sends the card records it
    const recorded = finalAmount + (sent ? walletShareCredited : 0);
    if (recorded !== finalAmount)
      db.run('UPDATE returns SET refund_amount = ?1 WHERE id = ?2 AND store_id = ?3', [
        recorded,
        a.returnId,
        a.storeId,
      ]);
    // #624: a store-credit / cash / manual completion must leave refunds <= paid, or the whole section rolls back
    if (!plan.isGatewayRefund && plan.orderId && before)
      assertWithinPaid(db, a.storeId, plan.orderId, before);
    // the refund document of a full return commits with the refund: after the money legs (it states them), never only in the
    // queued `order/refunded` job, whose enqueue can fail for good
    if (plan.isInventoryRestoring && plan.orderId && plan.isFullReturn && !reversed)
      settleFiscalOnReversal(db, {
        storeId: a.storeId,
        orderId: plan.orderId,
        now,
        // the merchant's explicit choice (a refund to the card has none): the credit note states it as its own line
        ...(a.deliveryFee && !plan.isGatewayRefund
          ? {
              deliveryFeeOf: {
                returnId: a.returnId,
                choice: deliveryFeeOf(a.deliveryFee) as DeliveryFeeChoice,
              },
            }
          : {}),
      });
    return {
      returnId: a.returnId,
      replayed: false,
      refundAmount: recorded,
      tierCarryWaived: plan.tierLines.reduce((n, l) => n + l.carryWaived, 0),
      walletCredited,
      walletShareCredited,
      ...(sent ? { alreadyReversed: reversed } : {}),
    };
  });
}

// ---------------------------------------------------------------- the GL adjustments

function isGatewayRefundMethod(m: string | null | undefined): boolean {
  return GATEWAY_REFUND_METHODS.includes(m ?? '');
}

/** Where a completed partial return's money went (resolveReturnRefundLegs): read from what the completion committed. */
export function resolveReturnRefundLegs(
  db: SyncSql,
  a: { storeId: string; orderId: string; returnId: string }
): { gateway: number; wallet: number; storeCredit: number } | null {
  const ret = db.all(
    `SELECT refund_method, refund_amount FROM returns WHERE id = ?1 AND store_id = ?2 AND order_id = ?3 AND status = 'completed'`,
    [a.returnId, a.storeId, a.orderId]
  )[0];
  if (!ret) return null;
  const rows = db.all(
    `SELECT amount, idempotency_key FROM wallet_transactions WHERE store_id = ?1 AND return_id = ?2 AND type = 'refund_credit'`,
    [a.storeId, a.returnId]
  );
  const walletFor = (prefix: string) =>
    rows
      .filter(r => String(r.idempotency_key).startsWith(prefix))
      .reduce((s, r) => s + num(r.amount), 0);
  const method = (ret.refund_method as string | null) ?? null;
  const amount = num(ret.refund_amount);
  if (isGatewayRefundMethod(method)) {
    const wallet = walletFor(RETURN_WALLET_SHARE_KEY_PREFIX);
    const gateway = amount - wallet;
    if (gateway < 0 || amount <= 0) return null;
    return { gateway, wallet, storeCredit: 0 };
  }
  if (method === 'store_credit') {
    const wallet = walletFor('return-credit:');
    if (wallet > 0) return { gateway: 0, wallet, storeCredit: 0 };
    if (amount <= 0) return null;
    return { gateway: 0, wallet: 0, storeCredit: amount };
  }
  return null;
}

/**
 * What a single-line backorder cancel gives back (Ruling NZ-FEAT-1), computed INSIDE the cancel's section exactly as the
 * Postgres `cancelBackorder` does inside its transaction: the line's share net of discount plus its tax share, prior reversals
 * (returns, other cancels) counted, this cancel's own marker excluded by key. `notify` = money was taken AND some comes back.
 */
export function backorderCancelAllocation(
  db: SyncSql,
  storeId: string,
  orderId: string,
  refundKey: string,
  requested: Array<{ orderItemId: string; quantity: number }>
): { refundAmount: number; notify: boolean; booksWait: boolean } {
  const order = orderMoney(db, storeId, orderId);
  if (!order) return { refundAmount: 0, notify: false, booksWait: false };
  const { prevQty, prevAdjustment } = priorReversed(db, storeId, orderId, refundKey);
  const alloc = allocatePartialReturn({
    subtotal: order.subtotal,
    discount: order.discount,
    tax: order.goodsTax,
    taxIncludedInPrice: order.taxIncludedInPrice,
    lines: orderLines(db, storeId, orderId).map(l => ({ ...l, priceSource: l.priceSource })),
    bogoDiscount: freeUnitDiscount(orderLines(db, storeId, orderId), order.discount),
    prevQty,
    requested,
    prevAdjustment,
  });
  const status = db.all('SELECT payment_status FROM orders WHERE id = ?1 AND store_id = ?2', [
    orderId,
    storeId,
  ])[0]?.payment_status;
  return {
    refundAmount: alloc.cashCredit,
    notify: status === 'paid' && alloc.cashCredit > 0,
    // money was taken and the cancel sends none back: the books and the refund document wait for the real refund
    booksWait: (status === 'paid' || status === 'partially_refunded') && alloc.cashCredit > 0,
  };
}

/** A cancelled backorder line of a paid order (its marker says so): no refund is booked or documented under its key. */
export function backorderBooksWait(
  db: SyncSql,
  storeId: string,
  orderId: string,
  refundKey: string
): boolean {
  if (!refundKey.startsWith('backorder:')) return false;
  return db
    .all(
      `SELECT metadata FROM order_events
        WHERE store_id = ?1 AND order_id = ?2 AND to_status = 'backorder_line_cancelled'`,
      [storeId, orderId]
    )
    .some(row => {
      const m = JSON.parse(String(row.metadata ?? 'null')) as {
        refundKey?: string;
        booksWait?: boolean;
      } | null;
      return m?.refundKey === refundKey && m.booksWait === true;
    });
}

export function postPartialReturnJournal(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    refundKey: string;
    items: Array<{ orderItemId: string; quantity: number }>;
    now?: number;
  }
): { posted: number; skipped?: string } {
  const { storeId, orderId, refundKey } = a;
  sid(orderId, 'orderId');
  sid(refundKey, 'refundKey');
  if (!Array.isArray(a.items)) throw new MoneyError('BAD_ARGS', 'items', 400);
  return db.transactionSync(() => {
    const order = orderMoney(db, storeId, orderId);
    if (!order) return { posted: 0, skipped: 'order-not-found' };
    const lines = orderLines(db, storeId, orderId);
    const baseSourceId = `${orderId}:partial:${refundKey}`;

    if (
      db.all(
        `SELECT id FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id IN (?2, ?3) LIMIT 1`,
        [storeId, baseSourceId, `${baseSourceId}:cogs`]
      )[0]
    )
      return { posted: 0, skipped: 'already-posted' };

    const cashOriginal = db.all(
      `SELECT id, status FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2`,
      [storeId, orderId]
    )[0];
    if (!cashOriginal) return { posted: 0, skipped: 'no-original-entry' };
    // a sale reversed whole and then corrected still has the correction's amount to refund against (refundJournalHeadroom)
    if (
      cashOriginal.status === 'reversed' &&
      refundJournalHeadroom(db, { storeId, orderId }).booked === 0
    )
      return { posted: 0, skipped: 'original-reversed' };
    const cogsOriginal = db.all(
      `SELECT id, status FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2`,
      [storeId, `${orderId}:cogs`]
    )[0];

    const { prevQty, reasons, prevAdjustment } = priorReversed(db, storeId, orderId, refundKey);
    const returnReason = reasons.get(refundKey) ?? undefined;
    const isBackorderCancel = refundKey.startsWith('backorder:');
    const thisAdjustment = isBackorderCancel
      ? 0
      : num(
          db.all(
            `SELECT COALESCE(SUM(ri.tier_adjustment), 0) AS s FROM return_items ri JOIN returns r ON r.id = ri.return_id
              WHERE ri.return_id = ?1 AND r.store_id = ?2`,
            [refundKey, storeId]
          )[0]?.s
        );
    const alloc = allocatePartialReturn({
      subtotal: order.subtotal,
      discount: order.discount,
      tax: order.goodsTax,
      taxIncludedInPrice: order.taxIncludedInPrice,
      lines: lines.map(l => ({ ...l, priceSource: l.priceSource })),
      bogoDiscount: freeUnitDiscount(lines, order.discount),
      prevQty,
      requested: a.items,
      prevAdjustment,
      thisAdjustment,
    });
    const { cashCredit, returnedLines } = alloc;
    if (returnedLines.length === 0) return { posted: 0, skipped: 'nothing-to-adjust' };

    let posted = 0;
    // a cancelled line of a paid order: only the stock value moves now; the sale is taken back by the refund that sends the money
    if (cashCredit > 0 && !backorderBooksWait(db, storeId, orderId, refundKey)) {
      // mirror the ORIGINAL sale entry's own cash account (never its wallet line: 2150 is credited by the wallet leg only)
      // the account of THIS return's refund method: a cash refund of a card sale leaves cash, not the card clearing account
      const refundMethod = isBackorderCancel
        ? null
        : ((db.all('SELECT refund_method FROM returns WHERE id = ?1 AND store_id = ?2', [
            refundKey,
            storeId,
          ])[0]?.refund_method as string | null | undefined) ?? null);
      const cashAccountId = refundCashAccountId(
        db,
        storeId,
        orderId,
        cashOriginal.id as string,
        refundMethod,
        a.now ?? Date.now()
      );
      const legs = isBackorderCancel
        ? null
        : resolveReturnRefundLegs(db, { storeId, orderId, returnId: refundKey });
      const creditLines: JournalLine[] = [];
      let creditTotal = cashCredit;
      const legLine = (accountId: string, amount: number, lineMemo: string) => {
        if (amount > 0)
          creditLines.push({
            accountId,
            debit: 0,
            credit: amount,
            lineMemo,
            refTable: 'orders',
            refId: order.id,
          });
      };
      if (legs) {
        creditTotal = legs.gateway + legs.wallet + legs.storeCredit;
        legLine(cashAccountId, legs.gateway, `Order ${order.orderNumber} partial refund`);
        if (legs.wallet > 0)
          legLine(
            healableAccountId(db, storeId, '2150', a.now ?? Date.now()),
            legs.wallet,
            `Order ${order.orderNumber} partial refund to customer wallet`
          );
        if (legs.storeCredit > 0)
          legLine(
            healableAccountId(db, storeId, '2160', a.now ?? Date.now()),
            legs.storeCredit,
            `Order ${order.orderNumber} partial refund as store credit`
          );
      } else {
        legLine(cashAccountId, cashCredit, `Order ${order.orderNumber} partial refund`);
      }
      // the refund-reversal invariant (ledger.ts refundJournalHeadroom): this return can never reverse more than the sale
      // still has booked, whichever order the refund events ran in. Clamp, record, alert; never abort.
      const room = refundJournalHeadroom(db, { storeId, orderId }).headroom;
      const post = Math.min(creditTotal, room);
      if (post < creditTotal)
        recordClampedRefundJournal(db, {
          storeId,
          orderId,
          wanted: creditTotal,
          posted: post,
          source: `partial_return:${refundKey}`,
          now: a.now ?? Date.now(),
        });
      const postLines = [
        ...refundDebitLines(db, {
          storeId,
          orderId,
          amount: post,
          revenueMemo:
            order.discount > 0 ? 'Sales return (net of pro-rata discount)' : 'Sales return',
        }),
        ...clampLinesToRoom(
          [{ accountId: cashAccountId, debit: creditTotal, credit: 0 }, ...creditLines],
          post
        ).filter(l => l.credit > 0),
      ];
      if (post > 0) {
        postEntry(db, {
          storeId,
          source: 'order',
          sourceId: baseSourceId,
          memo: `${isBackorderCancel ? 'Backorder line cancelled' : 'Partial return'} — Order ${order.orderNumber}${returnReason ? ` (${returnReason})` : ''}`,
          memoAr: isBackorderCancel
            ? `إلغاء بند طلب مسبق — طلب ${order.orderNumber}`
            : `مرتجع جزئي — طلب ${order.orderNumber}`,
          lines: postLines,
          now: a.now,
        });
        posted += 1;
      }
    }

    // COGS adjustment: only when the sale booked COGS and that entry still stands
    if (cogsOriginal && cogsOriginal.status !== 'reversed') {
      // a line the merchant did not restock never came back into inventory: its COGS stays expensed (written off)
      const notRestocked = new Set(
        db
          .all(`SELECT order_item_id FROM return_items WHERE return_id = ?1 AND condition = ?2`, [
            refundKey,
            NO_RESTOCK_CONDITION,
          ])
          .map(r => r.order_item_id as string)
      );
      const eligible = returnedLines.filter(({ line }) => {
        const full = lines.find(l => l.id === line.id);
        return !!full?.costPrice && full.costPrice > 0 && !notRestocked.has(line.id);
      });
      const cogsLines: JournalLine[] = [];
      let totalCogs = 0;
      if (eligible.length > 0) {
        const inventoryAccountId = systemAccountId(db, storeId, '1200');
        const cogsAccountId = systemAccountId(db, storeId, '5000');
        for (const { line, qty } of eligible) {
          const full = lines.find(l => l.id === line.id)!;
          const itemCogs = full.costPrice! * qty;
          totalCogs += itemCogs;
          cogsLines.push({
            accountId: inventoryAccountId,
            debit: itemCogs,
            credit: 0,
            lineMemo: `Inventory back — ${full.productName} × ${qty}`,
            refTable: 'order_items',
            refId: full.id,
          });
          cogsLines.push({
            accountId: cogsAccountId,
            debit: 0,
            credit: itemCogs,
            lineMemo: `COGS reversed — ${full.productName} × ${qty}`,
            refTable: 'order_items',
            refId: full.id,
          });
        }
      }
      if (totalCogs > 0) {
        postEntry(db, {
          storeId,
          source: 'order',
          sourceId: `${baseSourceId}:cogs`,
          memo: `COGS reversal (partial return) — Order ${order.orderNumber}`,
          memoAr: `عكس تكلفة البضاعة (مرتجع جزئي) — طلب ${order.orderNumber}`,
          lines: cogsLines,
          now: a.now,
        });
        posted += 1;
      }
    }
    return { posted };
  });
}

/** A partial refund made OUTSIDE a return (provider dashboard, "refund via provider" with an amount): DR 4090 / CR the sale's cash account. */
export function postAmountOnlyRefundJournal(
  db: SyncSql,
  a: { storeId: string; orderId: string; refundKey: string; amount: number; now?: number }
): { posted: number; skipped?: string } {
  const { storeId, orderId, refundKey, amount } = a;
  sid(orderId, 'orderId');
  sid(refundKey, 'refundKey');
  if (!Number.isSafeInteger(amount) || amount <= 0) return { posted: 0, skipped: 'invalid-amount' };
  return db.transactionSync(() => {
    const order = orderMoney(db, storeId, orderId);
    if (!order) return { posted: 0, skipped: 'order-not-found' };
    const sourceId = `${orderId}:partial:${refundKey}`;
    // the replay of 2026-11-23 to 2026-12-08 booked these refunds under the bare provider id, without `refund:`: same refund
    const bareId = `${orderId}:partial:${refundKey.replace(/^refund:/, '')}`;
    if (
      db.all(
        `SELECT id FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id IN (?2, ?3)`,
        [storeId, sourceId, bareId]
      )[0]
    )
      return { posted: 0, skipped: 'already-posted' };
    const sale = db.all(
      `SELECT id, status FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2`,
      [storeId, orderId]
    )[0];
    if (!sale) return { posted: 0, skipped: 'no-original-entry' };
    if (sale.status === 'reversed' && refundJournalHeadroom(db, { storeId, orderId }).booked === 0)
      return { posted: 0, skipped: 'original-reversed' };
    // never the wallet account of a wallet-paid sale (see refundCashAccountId)
    // an item-less manual return is booked here under its own id: its refund method decides the account; a provider refund has
    // a key that matches no return, so it keeps the sale's tender (the card clearing account)
    // REFUND-LIKE-SHOPIFY-1221: a refund booked from the admin dialog has no return row; its own order event holds the method
    const eventMethod = db.all(
      `SELECT json_extract(metadata, '$.method') AS m FROM order_events
        WHERE store_id = ?1 AND order_id = ?2 AND to_status = 'partial_refund_recorded'
          AND json_extract(metadata, '$.refundKey') = ?3 LIMIT 1`,
      [storeId, orderId, refundKey]
    )[0]?.m as string | null | undefined;
    const refundMethod =
      (db.all(
        'SELECT refund_method FROM returns WHERE id = ?1 AND store_id = ?2 AND order_id = ?3',
        [refundKey, storeId, orderId]
      )[0]?.refund_method as string | null | undefined) ??
      eventMethod ??
      null;
    // store credit: the cash never left, the customer is now owed it (2150, the wallet liability the wallet row mirrors)
    const cashAccountId =
      eventMethod === 'store_credit' && refundMethod === 'store_credit'
        ? healableAccountId(db, storeId, '2150', a.now ?? Date.now())
        : refundCashAccountId(
            db,
            storeId,
            orderId,
            sale.id as string,
            refundMethod,
            a.now ?? Date.now()
          );
    //the refund-reversal invariant (ledger.ts refundJournalHeadroom): never take more than the sale still has booked;
    // clamp, record and alert, never abort the refund
    const room = refundJournalHeadroom(db, { storeId, orderId }).headroom;
    if (room < amount) {
      recordClampedRefundJournal(db, {
        storeId,
        orderId,
        wanted: amount,
        posted: room,
        source: `amount_only:${refundKey}`,
        now: a.now ?? Date.now(),
      });
      if (room <= 0) return { posted: 0, skipped: 'clamped' };
    }
    const bookAmount = Math.min(amount, room);
    // the same VAT as on this refund's document, or the shipping's VAT would stay on 2100 after the shipping is refunded
    const vat = refundVat(db, { storeId, orderId, amount: bookAmount });
    const vatLines: JournalLine[] =
      vat > 0
        ? [
            {
              accountId: systemAccountId(db, storeId, '2100'),
              debit: vat,
              credit: 0,
              lineMemo: 'Tax reversed (pro-rata)',
              refTable: 'orders',
              refId: order.id,
            },
          ]
        : [];
    postEntry(db, {
      storeId,
      source: 'order',
      sourceId,
      memo: `Refund outside a return — Order ${order.orderNumber}`,
      memoAr: `استرداد خارج المرتجعات — طلب ${order.orderNumber}`,
      lines: [
        {
          accountId: systemAccountId(db, storeId, '4090'),
          debit: bookAmount - vat,
          credit: 0,
          lineMemo: 'Revenue refunded (no goods returned)',
          refTable: 'orders',
          refId: order.id,
        },
        ...vatLines,
        {
          accountId: cashAccountId,
          debit: 0,
          credit: bookAmount,
          lineMemo: `Order ${order.orderNumber} refund ${refundKey.slice('refund:'.length)}`,
          refTable: 'orders',
          refId: order.id,
        },
      ],
      now: a.now,
    });
    return { posted: 1 };
  });
}

/**
 * An amount only the provider reported (a refund made in its dashboard), not one sent from here or recorded by the merchant.
 * It has no books event of its own: the merchant records it as a return ("record only"), and that return is what is booked.
 */
function onlyReportedByProvider(
  db: SyncSql,
  storeId: string,
  orderId: string,
  m: { refundKey?: unknown; external?: unknown }
): boolean {
  const key = String(m.refundKey);
  if (m.external !== true || key.startsWith('instapay:')) return false;
  return !db.all(
    `SELECT 1 AS x FROM payment_events WHERE store_id = ?1 AND order_id = ?2 AND event_type = ?3
        AND json_extract(details, '$.refundId') = ?4 LIMIT 1`,
    [storeId, orderId, REFUND_EXECUTED_EVENT, key]
  )[0];
}

/**
 * Book every refund of an order whose sale entry was only just posted: a refund journal asked for before the sale existed was
 * skipped (`no-original-entry`) and nothing retries it. Read from the records themselves (completed returns, cancelled
 * backorder lines, amounts refunded outside a return) and posted under the keys the live refund job uses, so a job that is
 * still queued finds them booked. A refund made in the provider's dashboard is not booked here (`onlyReportedByProvider`).
 */
export function replayRefundJournals(
  db: SyncSql,
  a: { storeId: string; orderId: string; now?: number }
): void {
  const { storeId, orderId, now } = a;
  for (const e of db.all(
    `SELECT to_status, metadata FROM order_events
      WHERE store_id = ?1 AND order_id = ?2 AND to_status IN (?3, 'partial_refund_recorded') ORDER BY created_at, id`,
    [storeId, orderId, BACKORDER_CANCEL_MARKER]
  )) {
    const m = JSON.parse(String(e.metadata ?? '{}')) as {
      refundKey?: unknown;
      amount?: unknown;
      walletCredit?: unknown;
      external?: unknown;
      items?: Array<{ orderItemId: string; quantity: number }>;
    } | null;
    if (typeof m?.refundKey !== 'string') continue;
    if (e.to_status === BACKORDER_CANCEL_MARKER) {
      if (Array.isArray(m.items) && m.items.length > 0)
        postPartialReturnJournal(db, {
          storeId,
          orderId,
          refundKey: m.refundKey,
          items: m.items,
          now,
        });
    } else if (
      num(m.amount) + num(m.walletCredit) > 0 &&
      !onlyReportedByProvider(db, storeId, orderId, m)
    )
      // the event holds the provider's refund id; the live job books it as `refund:<id>` (a store credit given from the admin
      // dialog holds only `walletCredit`, REFUND-LIKE-SHOPIFY-1221)
      postAmountOnlyRefundJournal(db, {
        storeId,
        orderId,
        refundKey: m.refundKey.startsWith('refund:') ? m.refundKey : `refund:${m.refundKey}`,
        amount: num(m.amount) || num(m.walletCredit),
        now,
      });
  }
  if (everyUnitReturned(db, storeId, orderId)) {
    postRefundJournal(db, { storeId, orderId, now });
    return;
  }
  for (const r of db.all(
    `SELECT id FROM returns WHERE store_id = ?1 AND order_id = ?2 AND status = 'completed' AND type IN ('return', 'refund')
      ORDER BY refunded_at, id`,
    [storeId, orderId]
  ))
    postPartialReturnJournal(db, {
      storeId,
      orderId,
      refundKey: r.id as string,
      items: returnItems(db, r.id as string).map(i => ({
        orderItemId: i.order_item_id as string,
        quantity: num(i.quantity),
      })),
      now,
    });
}

// ---------------------------------------------------------------- admin refund quote (STORE-QA-76)

export interface OrderRefundQuote {
  orderId: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  currency: string;
  customerId: string | null;
  total: number;
  paid: number;
  refunded: number;
  /** the ONE refundable balance across every channel (#624), never below 0 */
  refundable: number;
  /** not in `refundable`: an earlier refund without proof from the provider may still take it (`heldBack`) */
  held: number;
  /** the provider of the newest captured payment (null: COD / unpaid), so the admin offers only the methods that can work */
  paymentProvider: string | null;
  /** can a return be opened for this order right now (delivered; a guest order is fine, GUEST-RET-1)? `reason` says why not */
  returnable: { ok: true } | { ok: false; reason: 'NOT_DELIVERED' | 'GUEST_ORDER' };
  lines: Array<{
    orderItemId: string;
    productId: string;
    name: string;
    /** the product's Arabic name today (null: none, or the product is gone); the order line snapshots `name` only */
    nameAr: string | null;
    unitPrice: number;
    quantity: number;
    /** units still open to a return: ordered - claimed by a live return - backorder cancels */
    remaining: number;
    trackInventory: boolean;
    bundleGroupId: string | null;
  }>;
  /** the delivery fee the customer paid (piastres, 0 = none): never part of `estimate`; the dialog says so instead of leaving it unsaid */
  shipping: number;
  /** REFUND-LIKE-SHOPIFY-1221: the part of `shipping` not yet paid back by an earlier refund (piastres, never below 0) */
  shippingRefundable: number;
  /** only when `items` was asked: what those lines pay back in all outside the card (piastres): the goods' share */
  estimate: number | null;
  /** only when `items` was asked: the same per way of paying back, and how much of it goes to the customer wallet */
  figures: RefundFigures | null;
  /** only when `items` was asked: they cover every line, so the whole-order path (and its restock-everything rule) applies */
  coversWholeOrder: boolean;
  /** only when `coversWholeOrder`: the figures with the delivery fee kept by the shop, and with it given back */
  feeFigures: { kept: RefundFigures; returned: RefundFigures } | null;
}

/**
 * Read-only: what the admin refund / new-return dialogs show before anything moves. The figures come from the same helpers
 * the writers use (`refundableBalance`, the claimed-quantity rule of `createReturn`, the completion's own `planReturn`), so the
 * number shown is the number the server enforces.
 */
export function quoteOrderRefund(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    items?: Array<{ orderItemId: string; quantity: number }>;
    walletFeature?: boolean;
    /** the refund about to be booked: a card hold an earlier try of it left does not count against it */
    refundKey?: string;
  }
): OrderRefundQuote {
  const storeId = sid(a.storeId, 'storeId');
  const orderId = sid(a.orderId, 'orderId');
  const order = orderMoney(db, storeId, orderId);
  if (!order) throw new MoneyError('ORDER_NOT_FOUND', 'order not found', 404);
  const head = db.all(
    'SELECT payment_status, currency FROM orders WHERE id = ?1 AND store_id = ?2',
    [orderId, storeId]
  )[0];
  const paymentStatus = String(head?.payment_status ?? '');
  const bal = refundableBalance(db, storeId, orderId);
  const held = Math.min(heldBack(db, storeId, orderId), Math.max(0, bal.refundable));
  const lines = orderLines(db, storeId, orderId);
  const claimed = backorderCancelled(db, storeId, orderId).qty;
  for (const [itemId, q] of lineRefundedByItem(db, storeId, orderId, a.refundKey))
    claimed.set(itemId, (claimed.get(itemId) ?? 0) + q);
  for (const r of db.all(
    `SELECT ri.order_item_id, ri.quantity FROM return_items ri JOIN returns r ON r.id = ri.return_id
      WHERE r.store_id = ?1 AND r.order_id = ?2 AND r.status NOT IN ('rejected', 'cancelled')`,
    [storeId, orderId]
  ))
    claimed.set(
      r.order_item_id as string,
      (claimed.get(r.order_item_id as string) ?? 0) + num(r.quantity)
    );
  const tracked = new Set(
    db
      .all('SELECT id FROM products WHERE store_id = ?1 AND track_inventory = 1', [storeId])
      .map(r => r.id as string)
  );
  const namesAr = new Map(
    db
      .all(
        `SELECT DISTINCT p.id, p.name_ar FROM order_items i JOIN products p ON p.id = i.product_id
          WHERE i.order_id = ?1 AND p.store_id = ?2`,
        [orderId, storeId]
      )
      .map(r => [r.id as string, (r.name_ar as string | null) ?? null])
  );
  const provider =
    (db.all(
      `SELECT provider FROM payments WHERE order_id = ?1 AND status IN ('completed', 'partially_refunded', 'refunded')
          AND COALESCE(json_extract(metadata, '$.cancelReason'), '') <> 'switched_to_cash'
        ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      [orderId]
    )[0]?.provider as string | undefined) ?? null;

  let estimate: number | null = null;
  let figures: RefundFigures | null = null;
  let coversWholeOrder = false;
  let feeFigures: OrderRefundQuote['feeFigures'] = null;
  if (a.items !== undefined) {
    const want = new Map<string, number>();
    for (const i of a.items) {
      if (!Number.isInteger(i.quantity) || i.quantity < 1)
        throw new MoneyError('INVALID_QUANTITY', 'Quantity must be at least 1', 400);
      want.set(i.orderItemId, (want.get(i.orderItemId) ?? 0) + i.quantity);
    }
    for (const [lineId, q] of want) {
      const line = lines.find(l => l.id === lineId);
      if (!line) throw new MoneyError('INVALID_ITEM', `Order item ${lineId} not found`, 400);
      if (q + (claimed.get(lineId) ?? 0) > line.quantity)
        throw new MoneyError(
          'INVALID_QUANTITY',
          'Quantity exceeds remaining returnable quantity for this item',
          400
        );
    }
    coversWholeOrder = lines.length > 0 && lines.every(l => (want.get(l.id) ?? 0) >= l.quantity);
    const figuresFor = (deliveryFee?: DeliveryFeeChoice) =>
      refundFigures(
        db,
        storeId,
        {
          id: 'quote',
          order_id: orderId,
          type: 'refund',
          customer_id: order.customerId ?? guestReturnCustomerId(orderId),
          refund_amount: 0,
        },
        {
          overrides: {},
          walletFeature: a.walletFeature === true,
          asked: [...want].map(([orderItemId, quantity]) => ({
            id: orderItemId,
            order_item_id: orderItemId,
            quantity,
            product_name: lines.find(l => l.id === orderItemId)?.productName ?? '',
          })),
          ...(deliveryFee ? { deliveryFee } : {}),
        }
      );
    figures = figuresFor();
    if (coversWholeOrder)
      feeFigures = { kept: figuresFor('kept'), returned: figuresFor('returned') };
    const goods = figures.outside;
    estimate = goods
      ? Math.min(goods.outside + goods.wallet, Math.max(0, bal.refundable - held))
      : 0;
  }
  return {
    orderId,
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus,
    currency: String(head?.currency ?? 'EGP'),
    customerId: order.customerId,
    total: order.total,
    paid: bal.paid,
    refunded: bal.refunded,
    refundable: Math.max(0, bal.refundable - held),
    held,
    paymentProvider: provider,
    returnable:
      order.status !== 'delivered' ? { ok: false, reason: 'NOT_DELIVERED' } : { ok: true },
    lines: lines.map(l => ({
      orderItemId: l.id,
      productId: l.productId,
      name: l.productName,
      nameAr: namesAr.get(l.productId) ?? null,
      unitPrice: l.price,
      quantity: l.quantity,
      remaining: Math.max(0, l.quantity - (claimed.get(l.id) ?? 0)),
      trackInventory: tracked.has(l.productId),
      bundleGroupId: l.bundleGroupId,
    })),
    shipping: Math.max(0, order.shipping),
    // never above the order's ONE refundable balance: a refund that paid the order back without naming the fee leaves none to offer
    shippingRefundable: Math.max(
      0,
      Math.min(
        order.shipping - shippingRefunded(db, storeId, orderId, a.refundKey),
        bal.refundable - held
      )
    ),
    estimate,
    figures,
    coversWholeOrder,
    feeFigures,
  };
}
