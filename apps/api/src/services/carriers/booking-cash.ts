import { AWAITING_PAYMENT_CONFIRMATION } from '@ebda/shared';

/**
 * The cash a courier collects for an order, decided in ONE place for every way a parcel gets
 * booked (the order page press, the booking job, the assistant) and for the amount the card shows.
 *
 * Principle: when the system is not sure, it refuses with a plain sentence and points to Manual.
 * It never guesses an amount. Money is integer piastres.
 *
 *   paid order, or the wallet covers the total          -> 0 (also with an old open cash row left over)
 *   one open cash row equal to total minus the wallet   -> that amount
 *   an unpaid order with a cancelled backordered unit     -> refuse (the cash row is not trusted)
 *   anything else (the row differs, no cash row on an unpaid order such as a phone order,
 *   InstaPay still waiting, a state we do not know)     -> refuse
 */
type CashOrder = {
  status: string;
  total: number;
  walletAmount?: number | null;
  paymentStatus?: string | null;
  /** A backordered unit of this order was cancelled after it was placed. */
  backorderCancelled?: boolean;
  payments?: Array<{ provider: string; status: string; amount: number; createdAt?: Date }>;
};

type CashRefusal =
  | 'invalid'
  | 'awaiting_transfer'
  | 'transfer_waiting'
  | 'no_cod_row'
  | 'backorder_cancelled'
  | 'cod_mismatch';

export type CashDecision =
  | { ok: true; amount: number; why: 'paid' | 'wallet' | 'cod_row' }
  | { ok: false; code: string; reason: CashRefusal; message: string };

const OPEN_COD = ['pending', 'cod_pending', 'processing'];
const WAITING_TRANSFER = ['pending', 'processing', 'cod_pending'];

const WAY_OUT = 'Use Manual delivery for this order, or fix the payment first.';

export function cashForBooking(order: CashOrder): CashDecision {
  const total = order.total;
  const wallet = order.walletAmount ?? 0;
  if (!Number.isInteger(total) || total < 0 || !Number.isInteger(wallet) || wallet < 0) {
    return {
      ok: false,
      code: 'CASH_UNCLEAR',
      reason: 'invalid',
      message: `The cash for this order could not be worked out. ${WAY_OUT}`,
    };
  }
  const due = total - wallet;
  const payments = order.payments ?? [];

  if (order.status === AWAITING_PAYMENT_CONFIRMATION) {
    return {
      ok: false,
      code: 'CASH_UNCLEAR',
      reason: 'awaiting_transfer',
      message: `The InstaPay transfer for this order is not confirmed yet. ${WAY_OUT}`,
    };
  }
  if (order.paymentStatus === 'paid') return { ok: true, amount: 0, why: 'paid' };
  if (due <= 0) return { ok: true, amount: 0, why: 'wallet' };

  if (
    payments.some(p => p.provider === 'instapay' && WAITING_TRANSFER.includes(p.status)) &&
    order.paymentStatus !== 'paid'
  ) {
    return {
      ok: false,
      code: 'CASH_UNCLEAR',
      reason: 'transfer_waiting',
      message: `An InstaPay transfer for this order is still waiting. ${WAY_OUT}`,
    };
  }

  if (order.backorderCancelled) {
    return {
      ok: false,
      code: 'CASH_UNCLEAR',
      reason: 'backorder_cancelled',
      message: `A unit of this order was cancelled after it was placed, so the cash to collect cannot be worked out. ${WAY_OUT}`,
    };
  }

  const open = payments
    .filter(p => p.provider === 'cod' && OPEN_COD.includes(p.status))
    .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  if (open.length === 0) {
    return {
      ok: false,
      code: 'CASH_UNCLEAR',
      reason: 'no_cod_row',
      message: `This order is not paid and has no cash-on-delivery amount (for example a phone order). ${WAY_OUT}`,
    };
  }
  if (open.some(p => p.amount !== due)) {
    return {
      ok: false,
      code: 'CASH_UNCLEAR',
      reason: 'cod_mismatch',
      message: `The cash-on-delivery amount does not match what the customer still owes. ${WAY_OUT}`,
    };
  }
  return { ok: true, amount: due, why: 'cod_row' };
}

/** Piastres to a plain "1,050.00" for a sentence. */
export function egp(piastres: number): string {
  return (piastres / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
