/**
 * BOOKS rows 755 and 760: the two repair alerts must name the repair that really runs. A text that sends an operator to the
 * wrong step (a retry that does not exist, a loyalty reversal that takes points for kept items) is a defect.
 */
import { describe, expect, it } from 'vitest';
import {
  courierReceiptUnappliedBody,
  loyaltyReversalMissingBody,
} from '@api/lib/accounting/books-alert-texts';

describe('courierReceiptUnappliedBody', () => {
  const body = courierReceiptUnappliedBody({ count: 2, carrier: 'bosta', codes: ['A', 'B'] });
  it('names the nightly sweep that really retries, not "the next import or sale"', () => {
    expect(body).toContain('accounting-daily-close');
    expect(body).not.toMatch(/next import or sale/i);
    expect(body).toContain('same shipment');
  });
  it('carries counts and codes only', () => {
    expect(body).toContain('2 order(s)');
    expect(body).toContain('bosta');
    expect(body).toContain('(A, B)');
  });
});

describe('loyaltyReversalMissingBody', () => {
  const body = loyaltyReversalMissingBody(3);
  it('tells a partial return apart from a full refund', () => {
    expect(body).toContain('3 refunded order(s)');
    expect(body).toMatch(/Partial return/);
    expect(body).toMatch(/do NOT re-run the whole-order reversal/);
  });
  it('no longer gives the blanket instruction', () => {
    expect(body).not.toMatch(
      /^[^.]*\. Re-run the order's loyalty reversal \(idempotent\)\. Reported once a day\.$/
    );
  });
});
