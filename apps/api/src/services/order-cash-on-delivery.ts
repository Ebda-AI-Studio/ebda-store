import { AppError } from '../middleware/error-handler';
import { storeDb } from '../lib/repo-factory';
import { AWAITING_PAYMENT_CONFIRMATION } from '@ebda/shared';
import { PaymentService } from './payment-providers/payment.factory';
import { assertGoldPaymentAllowed } from './gold-rate/payment-policy';

/**
 * "The courier collects the cash" for an order that has no cash row (a phone order).
 *
 * The merchant says it on the order; from then on it is a normal cash order: ONE cash row of the existing kind
 * (`cod`, `cod_pending`), amount = what is still owed = total minus the wallet part, integer piastres, worked out here and
 * never sent by the client. The booking rule (`cashForBooking`) and "delivered = paid" then work unchanged.
 *
 * Refused, each with a plain sentence: a cancelled or refunded order, a paid order, an order with money already taken,
 * an order with a payment link or an InstaPay transfer waiting (the cash would be asked a second time), nothing owed.
 * Pressing twice returns the same row. An open row of another amount (the order was edited since) is not touched: the
 * booking refuses it, as it does for any cash row that differs from what is owed.
 */
const OPEN_ONLINE = ['pending', 'processing'];
const OPEN_COD = ['cod_pending', 'pending', 'processing'];

/**
 * A capture the gateway reported with another amount (or none) is HELD by the payment store: the order stays unpaid and the row
 * keeps its status, but the money was taken. It counts as money taken.
 */
function heldAsMismatch(metadata: unknown): boolean {
  let m = metadata;
  if (typeof m === 'string') {
    try {
      m = JSON.parse(m);
    } catch {
      return false;
    }
  }
  return (
    !!m && typeof m === 'object' && (m as { amountMismatch?: unknown }).amountMismatch === true
  );
}

export async function markCashOnDelivery(
  storeId: string,
  orderId: string,
  userId: string
): Promise<{ orderNumber: string; amount: number; replayed: boolean }> {
  const db = await storeDb(storeId);
  const order = await db.order.findFirst({
    where: { id: orderId, storeId },
    include: { payments: true, items: { select: { goldSnapshot: true } } },
  });
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');

  if (order.status === 'cancelled' || order.status === 'refunded')
    throw new AppError(
      409,
      'ORDER_NOT_PAYABLE',
      'This order is cancelled or refunded, so no cash can be collected for it.'
    );
  if (order.paymentStatus === 'paid')
    throw new AppError(
      409,
      'ALREADY_PAID',
      'This order is already paid, so the courier has no cash to collect.'
    );
  if (order.paymentStatus !== 'unpaid' && order.paymentStatus !== 'failed')
    throw new AppError(
      409,
      'ORDER_NOT_PAYABLE',
      'This order has a refund or a dispute, so cash cannot be set up for it here.'
    );

  const payments = order.payments ?? [];
  const open = payments.find(p => p.provider === 'cod' && OPEN_COD.includes(p.status));
  if (open) return { orderNumber: order.orderNumber, amount: open.amount, replayed: true };
  const waitingTransfer =
    order.status === AWAITING_PAYMENT_CONFIRMATION ||
    payments.some(p => p.provider === 'instapay' && OPEN_ONLINE.includes(p.status));
  if (waitingTransfer)
    throw new AppError(
      409,
      'PAYMENT_WAITING',
      'An InstaPay transfer is waiting for this order. Confirm it, or wait for it to expire, first, otherwise the customer could pay twice.'
    );
  if (payments.some(p => p.provider !== 'cod' && OPEN_ONLINE.includes(p.status)))
    throw new AppError(
      409,
      'PAYMENT_WAITING',
      'A payment link is open for this order. Wait for it to be paid or expire first, otherwise the customer could pay twice.'
    );
  if (
    payments.some(
      p => p.provider !== 'cod' && (p.status === 'completed' || heldAsMismatch(p.metadata))
    )
  )
    throw new AppError(
      409,
      'PAYMENT_TAKEN',
      'Part of this order was already paid. Use Manual delivery for it.'
    );

  const due = order.total - (order.walletAmount ?? 0);
  if (!Number.isInteger(due) || due <= 0)
    throw new AppError(
      409,
      'NOTHING_OWED',
      'Nothing is owed on this order, so the courier has no cash to collect.'
    );

  // The same gates as the checkout cash branch (payments/create): cash must be switched on for the shop, and an order priced
  // from gold lines is prepaid unless the shop allows deferred payment (Ruling SHARIA-GOLD-1).
  const cashOn = await db.paymentConfig.findFirst({
    where: { storeId, provider: 'cod', isEnabled: true },
    select: { id: true },
  });
  if (!cashOn)
    throw new AppError(
      409,
      'COD_NOT_AVAILABLE',
      'Cash on delivery is switched off in your payment settings. Switch it on, or use Manual delivery.'
    );
  if (
    (order.items ?? []).some(
      (i: { goldSnapshot?: unknown }) => i.goldSnapshot !== null && i.goldSnapshot !== undefined
    )
  ) {
    const store = await db.store.findUnique({ where: { id: storeId }, select: { settings: true } });
    assertGoldPaymentAllowed({
      hasGold: true,
      storeSettings: store?.settings,
      provider: 'cod',
      method: 'cod',
    });
  }

  const payment = await PaymentService.recordCodPayment({
    storeId,
    orderId,
    amount: due,
    currency: order.currency,
    // no fee is added: the order was priced by the merchant; the fee frozen on the order (0 for a phone order) is what is recorded
    metadata: {
      codFee: order.codFee ?? 0,
      originalTotal: order.total - (order.codFee ?? 0),
      source: 'merchant_cash_on_delivery',
    },
    userId,
  });
  return { orderNumber: order.orderNumber, amount: due, replayed: payment.replayed };
}
