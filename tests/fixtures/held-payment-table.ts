/**
 * THE TABLE: what a payment ends as, for every order of (a signed message, a status answer) and every repeat of them.
 * One table, run on the Durable Object store (apps/api/workers-do/held-payment-table.test.ts, real StoreDO on workerd): the
 * path production runs. (Postgres does not run in production; it keeps its own tests, see the header note below.)
 *
 * Signed message ("M"), always confirmed by the gateway, amount due 10_000 EGP-piastres:
 *   short     states 9_000 EGP            over      states 11_000 EGP
 *   currency  states 10_000 USD           matching  states 10_000 EGP
 * Status answer ("A"), what "Refresh payment" / the sweep / the guest return fetch from the gateway:
 *   unstated  completed, NO amount (Kashier without an order amount)
 *   orderTotalOnly  completed (CAPTURED), the answer carries ONLY the order's own amount, no captured/paid field: built
 *                   by the real Kashier adapter + bridge in the runner (an order total is never a stated paid amount)
 *   short     completed, states 9_000 EGP       matching  completed, states 10_000 EGP
 *
 * End state (paid = the order is paid; hold = payments.metadata.amountMismatch):
 *
 *   M then A     unstated        short           matching
 *   short        unpaid, hold    unpaid, hold    PAID, no hold
 *   over         unpaid, hold    unpaid, hold    PAID, no hold
 *   currency     unpaid, hold    unpaid, hold    PAID, no hold
 *   matching     PAID, no hold   PAID, no hold   PAID, no hold
 *
 *   A then M     short / over / currency      matching
 *   unstated     PAID, hold (paid by status    PAID, no hold
 *                only, then a bad message)
 *   short        unpaid, hold                  PAID, no hold
 *   matching     PAID, hold                    PAID, no hold
 *
 * In every row the order is paid AT MOST ONCE (one fan-out), and a hold carries ONE event per distinct statement.
 *
 * Postgres differs on ONE point and only for MESSAGES: its webhook accepts an over amount or another currency as paid
 * (it only ever held a SHORT amount in the payment's own currency), so a message "over" or "currency" holds nothing there.
 * (Not run here: Postgres has no production runtime.)
 */

export const TOTAL = 10_000;

export type Message = 'short' | 'over' | 'currency' | 'matching';
export type Answer = 'unstated' | 'orderTotalOnly' | 'short' | 'matching';
export type Step = { m: Message } | { a: Answer };

const MESSAGES: Message[] = ['short', 'over', 'currency', 'matching'];
const ANSWERS: Answer[] = ['unstated', 'orderTotalOnly', 'short', 'matching'];
const BAD: Message[] = ['short', 'over', 'currency'];

/** What a signed message states. */
export const messageStates = (m: Message): { amount: number; currency: string } =>
  m === 'short'
    ? { amount: TOTAL - 1000, currency: 'EGP' }
    : m === 'over'
      ? { amount: TOTAL + 1000, currency: 'EGP' }
      : m === 'currency'
        ? { amount: TOTAL, currency: 'USD' }
        : { amount: TOTAL, currency: 'EGP' };

/** What a gateway status answer states (undefined = nothing). */
export const answerStates = (a: Answer): { paidAmount?: number; paidCurrency?: string } =>
  a === 'orderTotalOnly'
    ? (() => {
        throw new Error('orderTotalOnly is built by the real adapter, not stated here');
      })()
    : a === 'unstated'
      ? {}
      : a === 'short'
        ? { paidAmount: TOTAL - 1000, paidCurrency: 'EGP' }
        : { paidAmount: TOTAL, paidCurrency: 'EGP' };

interface End {
  paid: boolean;
  hold: boolean;
}

export interface Row {
  name: string;
  steps: Step[];
  /** the order of the two steps is irrelevant for the end state (run as two at once as well) */
  end: End;
}

const PAID_CLEAN: End = { paid: true, hold: false };
const UNPAID_HOLD: End = { paid: false, hold: true };

const row = (steps: Step[], end: End): Row => ({
  name: steps.map(s => ('m' in s ? `M:${s.m}` : `A:${s.a}`)).join(' > '),
  steps,
  end,
});

export const TABLE: Row[] = [];
// M then A
for (const m of MESSAGES)
  for (const a of ANSWERS) {
    const end = m === 'matching' ? PAID_CLEAN : a === 'matching' ? PAID_CLEAN : UNPAID_HOLD; // see the table above
    TABLE.push(row([{ m }, { a }], end));
  }
// A then M
for (const a of ANSWERS)
  for (const m of MESSAGES) {
    const end: End =
      m === 'matching'
        ? PAID_CLEAN
        : a === 'short'
          ? UNPAID_HOLD // the short answer held it, the bad message holds it again
          : { paid: true, hold: true }; // it was paid by the answer, the bad message flags it
    TABLE.push(row([{ a }, { m }], end));
  }
// repeats: many answers that state nothing, then one that states the amount due (and the reverse order)
for (const m of BAD) {
  TABLE.push(row([{ m }, { a: 'unstated' }, { a: 'unstated' }, { a: 'matching' }], PAID_CLEAN));
  TABLE.push(row([{ m }, { a: 'matching' }, { a: 'unstated' }, { a: 'unstated' }], PAID_CLEAN));
  TABLE.push(
    row(
      [{ m }, { a: 'unstated' }, { a: 'unstated' }, { a: 'unstated' }, { a: 'unstated' }],
      UNPAID_HOLD
    )
  );
  TABLE.push(row([{ m }, { a: 'unstated' }, { m: 'matching' }, { a: 'unstated' }], PAID_CLEAN));
}
// an order total is never a stated paid amount: a short statement, then CAPTURED answers that carry only the order's
// own amount (the three adapters used to report it as the paid amount): still held, the flag kept, never paid
for (const m of BAD) {
  TABLE.push(row([{ m }, { a: 'orderTotalOnly' }], UNPAID_HOLD));
  TABLE.push(row([{ m }, { a: 'orderTotalOnly' }, { a: 'orderTotalOnly' }], UNPAID_HOLD));
  TABLE.push(row([{ m }, { a: 'orderTotalOnly' }, { a: 'matching' }], PAID_CLEAN));
}
