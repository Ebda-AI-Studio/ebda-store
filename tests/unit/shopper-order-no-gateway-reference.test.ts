/** The gateway's session / invoice reference is the merchant's and the server's: a shopper's order never carries it. */
import { describe, expect, it } from 'vitest';
import {
  redactOrderForCustomer,
  redactPaymentForCustomer,
} from '../../apps/api/src/services/gold-rate/public';

const SESSION = 'a1b2c3#kcs_test_session';
const payment = {
  id: 'p1',
  provider: 'kashier',
  status: 'completed',
  amount: 100,
  transactionId: 'ORD-1001',
  invoiceId: SESSION,
  paymentUrl: `https://checkout.kashier.io/session/${SESSION}`,
  metadata: { instruction: { kind: 'redirect', url: SESSION } },
};

describe("a shopper's copy of an order", () => {
  it.each([
    ['with lines', { id: 'o1', items: [], payments: [payment] }],
    ['without lines', { id: 'o1', payments: [payment] }],
  ])('%s holds no gateway session reference', (_name, order) => {
    const shown = redactOrderForCustomer(order);
    expect(JSON.stringify(shown)).not.toContain('kcs_');
    expect(shown.payments[0]).toEqual({
      id: 'p1',
      provider: 'kashier',
      status: 'completed',
      amount: 100,
      transactionId: 'ORD-1001',
    });
    // the stored row is untouched: refunds and status reads still have it
    expect(order.payments[0]!.invoiceId).toBe(SESSION);
  });
});

describe('the code a shopper pays with', () => {
  const CODE = '900123456';
  const AHEAD = new Date(Date.now() + 86_400_000).toISOString();
  const until = (expiresAt?: unknown) => ({ instruction: { kind: 'reference-code', expiresAt } });
  const fawry = {
    ...payment,
    provider: 'fawry',
    status: 'pending',
    invoiceId: CODE,
    metadata: until(AHEAD),
  };
  const shownFor = (p: object, order: object = { status: 'pending', paymentStatus: 'unpaid' }) =>
    redactOrderForCustomer({ id: 'o1', items: [], ...order, payments: [p] }).payments[0] as Record<
      string,
      unknown
    >;

  it('a pending Fawry payment carries it under its own name, never as the raw reference', () => {
    const shown = shownFor(fawry);
    expect(shown.fawryPayCode).toBe(CODE);
    expect(shown).not.toHaveProperty('invoiceId');
  });

  it.each(['completed', 'expired', 'cancelled', 'refunded', 'failed'])(
    'a %s Fawry payment shows none',
    status => {
      expect(JSON.stringify(shownFor({ ...fawry, status }))).not.toContain(CODE);
    }
  );

  it.each([
    ['a cancelled order', { status: 'cancelled', paymentStatus: 'unpaid' }],
    ['a paid order', { status: 'processing', paymentStatus: 'paid' }],
  ])('%s shows none', (_name, order) => {
    expect(JSON.stringify(shownFor(fawry, order))).not.toContain(CODE);
  });

  it.each([
    ['past its end', until('2000-01-01T00:00:00Z')],
    ['with no end time', until()],
    ['with an unreadable end time', until('soon')],
    ['read without metadata', undefined],
  ])('a code %s shows none', (_name, metadata) => {
    expect(JSON.stringify(shownFor({ ...fawry, metadata }))).not.toContain(CODE);
  });

  it('a single payment answered without its order, or with a closed one, shows none', () => {
    const closed = { status: 'cancelled', paymentStatus: 'unpaid' };
    expect(JSON.stringify(redactPaymentForCustomer(fawry))).not.toContain(CODE);
    expect(JSON.stringify(redactPaymentForCustomer(fawry, closed))).not.toContain(CODE);
  });

  it.each(['kashier', 'paymob', 'geidea', 'someone_new'])('a pending %s payment shows none', p => {
    expect(JSON.stringify(shownFor({ ...fawry, provider: p }))).not.toContain(CODE);
  });
});
