/**
 * The wording of two books alerts, in one place so a test can read it. Each text names the repair that REALLY runs (BOOKS rows
 * 755 and 760): an alert that sends an operator to the wrong step is worse than no alert.
 */

/** A courier receipt that could not be applied to its paid order. Counts and codes only, never row content. */
export function courierReceiptUnappliedBody(a: {
  count: number;
  carrier: string;
  codes: string[];
}): string {
  return (
    `${a.count} order(s) have a ${a.carrier} receipt parked on Unapplied Settlement Receipts that could not be cleared ` +
    `(${a.codes.join(', ')}). The statement lines are booked. The nightly books check (accounting-daily-close) retries the ` +
    `receipt, and so does the same shipment appearing in a new statement; a later import of OTHER shipments does not.`
  );
}

/**
 * Refunded orders whose earned loyalty points were never taken back. A full refund takes back every point earned; a partial
 * return takes back only the points of the items that went back (`refund-revoke:<earnId>:p:<key>`), so the customer keeps the
 * points of what they kept. Re-running the whole-order reversal for a partial return would take points for kept items.
 */
export function loyaltyReversalMissingBody(count: number): string {
  return (
    `${count} refunded order(s) earned loyalty points that were never taken back. ` +
    `Check each order's returns first. Full refund: re-run the order's loyalty reversal (idempotent). ` +
    `Partial return: only the points of the returned items come back, so do NOT re-run the whole-order reversal ` +
    `(it would take points for items the customer kept); revoke that return's share only. Reported once a day.`
  );
}
