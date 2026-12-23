/**
 * ONE decision, pure: "was the cash a courier collected for a cancelled / refunded order already given back to the customer?"
 * Yes -> the merchant gets an information alert only; no -> the P1 "refund the customer, or keep the cash". A wrong yes is a
 * second payout asked of nobody, so every doubtful state answers NO (ask).
 *
 * Inputs are read by the caller (stock-books settleCodFromStatement) and nothing here touches the database:
 *  - paymentStatus: orders.payment_status
 *  - payments: the order's payment rows
 *  - refunded / refundable: refundableBalance(): the one balance across every refund channel (card, cash / bank / manual
 *    return, store credit, wallet give-back); refundable = paid - refunded
 *  - collectedTotal: the CUMULATIVE gross the courier collected for the order's shipments (this line included, suspected
 *    duplicates and undone lines excluded), so several lines cannot each hide under the COD amount
 *
 * Rule: given back = something WAS refunded and nothing is left to refund once the courier cash the balance does not know about
 * is added back. The balance knows the cash only when the COD payment is what captured the order: the order is captured
 * (paid / disputed / refunded), a COD payment is completed (or was refunded after: completed, refunded, partially_refunded;
 * never cod_pending / cancelled / failed / expired), and NO other payment was captured or refunded,
 * a bank transfer marked by hand included (a prepaid order the courier ALSO collected from is paid twice). Then only the part
 * of the collected total above the COD amount is extra.
 * In every other state the whole collected total is extra money nobody gave back.
 */
export interface CodCashPaymentRow {
  provider: string;
  /** how a payment marked by hand (provider `cod`) came in: 'cash' | 'bank_transfer'; empty = cash */
  method?: string | null;
  status: string;
  amount: number;
  refunded_amount: number;
}

const CAPTURED_ORDER = ['paid', 'disputed', 'refunded'];
const COD_CAPTURED = ['completed', 'refunded', 'partially_refunded'];
const NON_COD_CAPTURED = ['completed', 'refunded', 'partially_refunded'];

const wasCaptured = (p: CodCashPaymentRow) =>
  NON_COD_CAPTURED.includes(String(p.status)) || Number(p.refunded_amount) > 0;

/**
 * Money surely taken by something other than the courier's cash: with cash on top, the customer paid twice. Only a payment the
 * payment company confirmed counts. A bank transfer (provider `cod`) or InstaPay is confirmed by the merchant alone: it may be
 * the courier's own payout of this cash, and "give the customer this cash back" would then be a wrong payout.
 */
export function capturedOtherThanCash(payments: CodCashPaymentRow[]): boolean {
  return payments.some(p => p.provider !== 'cod' && p.provider !== 'instapay' && wasCaptured(p));
}

/**
 * The stricter reading, for "was the courier's cash given back?": a bank transfer marked by hand is not known to be that cash,
 * so its refund does not prove that the cash went back. In doubt the answer is no, and the merchant is asked.
 */
const isCourierCash = (p: CodCashPaymentRow) =>
  p.provider === 'cod' && p.method !== 'bank_transfer';

export function courierCashGivenBack(input: {
  paymentStatus: string;
  payments: CodCashPaymentRow[];
  refunded: number;
  refundable: number;
  collectedTotal: number;
}): boolean {
  const { paymentStatus, payments, refunded, refundable, collectedTotal } = input;
  if (!(refunded > 0)) return false;
  const otherCaptured = payments.some(p => !isCourierCash(p) && wasCaptured(p));
  const codPaid = payments
    .filter(p => isCourierCash(p) && COD_CAPTURED.includes(String(p.status)))
    .reduce((sum, p) => sum + Number(p.amount), 0);
  const codCaptured = CAPTURED_ORDER.includes(paymentStatus) && !otherCaptured && codPaid > 0;
  const extra = codCaptured ? Math.max(0, collectedTotal - codPaid) : collectedTotal;
  return refundable + extra <= 0;
}
