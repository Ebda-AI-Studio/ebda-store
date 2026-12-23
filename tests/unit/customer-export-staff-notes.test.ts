/**
 * Register row 4190: a customer's own data export handed them what the shop's staff had written about them (the note on the
 * customer record, the admin note on a return, the note on their affiliate record), with staff account ids and the text
 * typed on a wallet entry, which their wallet page never shows. Their own words stay.
 */
import { describe, it, expect } from 'vitest';
import { exportCustomerRows } from '@api/cf/erasure/store-do-sql';

const ROWS: Record<string, Record<string, unknown>> = {
  customers: { id: 'c1', first_name: 'Mona', notes: 'staff: pays late' },
  returns: {
    id: 'r1',
    reason: 'wrong size',
    customer_notes: 'the ring is tight',
    admin_notes: 'staff: third return this month',
    approved_by: 'staff-1',
    rejected_by: 'staff-2',
  },
  affiliates: {
    id: 'a1',
    email: 'm@b.test',
    notes: 'staff: ask before paying',
    approved_by: 'staff-1',
  },
  wallet_transactions: {
    id: 'w1',
    amount: 500,
    type: 'admin_adjust',
    actor_id: 'staff-1',
    note: 'staff: called about a late order',
  },
  wholesale_applications: {
    id: 'h1',
    notes: 'I sell to shops',
    decision_note: 'approved, welcome',
    decided_by: 'staff-1',
  },
  orders: {
    id: 'o1',
    customer_notes: 'leave it with the doorman',
    notes: 'staff: call before shipping',
    buyer_key: 'k',
    area_key: 'a',
    checkout_request_hash: 'h',
  },
  reviews: {
    id: 'v1',
    body: 'lovely',
    rejection_reason: 'staff: rude',
    spam_score: 7,
    spam_reasons: 'links',
  },
  instapay_order_receipts: {
    id: 'i1',
    note: 'for order 5',
    review_note: 'wrong amount',
    reviewed_by: 'staff-1',
    flags: '["duplicate"]',
  },
  // the shopper typed this one about their own address
  customer_addresses: { id: 'ad1', notes: 'ring the second bell' },
};

const sql = {
  exec: (q: string) => ({
    toArray: () => {
      const row = ROWS[/FROM (\w+)/.exec(q)?.[1] ?? ''];
      return row ? [{ ...row }] : [];
    },
  }),
};

const table = { kind: 'customer-pii', match: { userId: 'user_id' }, action: 'delete' } as const;
const REG = Object.fromEntries(Object.keys(ROWS).map(t => [t, table]));

const exported = () =>
  exportCustomerRows(sql as never, { kind: 'customer', userId: 'u1' } as never, REG);

describe('customer data export', () => {
  it.each([
    ['customers', 'notes'],
    ['returns', 'admin_notes'],
    ['returns', 'approved_by'],
    ['returns', 'rejected_by'],
    ['affiliates', 'notes'],
    ['affiliates', 'approved_by'],
    ['wallet_transactions', 'actor_id'],
    ['wallet_transactions', 'note'],
    ['wholesale_applications', 'decided_by'],
    ['orders', 'buyer_key'],
    ['orders', 'area_key'],
    ['orders', 'checkout_request_hash'],
    ['reviews', 'rejection_reason'],
    ['reviews', 'spam_score'],
    ['reviews', 'spam_reasons'],
    ['instapay_order_receipts', 'reviewed_by'],
    ['instapay_order_receipts', 'flags'],
  ])('leaves out what is the staff’s: %s.%s', (name, column) => {
    expect(exported()[name]).toHaveLength(1);
    expect(exported()[name][0]).not.toHaveProperty(column);
  });

  it('keeps the person’s own words and the rest of each row', () => {
    const t = exported();
    expect(t.returns[0]).toEqual({
      id: 'r1',
      reason: 'wrong size',
      customer_notes: 'the ring is tight',
    });
    expect(t.customers[0]).toEqual({ id: 'c1', first_name: 'Mona' });
    expect(t.customer_addresses[0].notes).toBe('ring the second bell');
    expect(t.orders[0]).toMatchObject({ customer_notes: 'leave it with the doorman', notes: null });
    expect(t.instapay_order_receipts[0]).toEqual({
      id: 'i1',
      note: 'for order 5',
      review_note: 'wrong amount',
    });
    expect(t.wallet_transactions[0]).toEqual({ id: 'w1', amount: 500, type: 'admin_adjust' });
    // the applicant is shown the decision, so it is theirs to take
    expect(t.wholesale_applications[0]).toEqual({
      id: 'h1',
      notes: 'I sell to shops',
      decision_note: 'approved, welcome',
    });
  });
});
