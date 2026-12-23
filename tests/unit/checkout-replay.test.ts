import { describe, expect, it } from 'vitest';
import { checkoutConflictDetails, checkoutIntentText, checkoutReplayVerdict } from '@ebda/shared';
import { createOrderSchema } from '@api/routes/public.routes';

type CheckoutIntent = Parameters<typeof checkoutIntentText>[0];

const base: CheckoutIntent = {
  shippingAddress: {
    firstName: 'Mona',
    lastName: 'Adel',
    address1: '1 Test St',
    country: 'EG',
    phone: '01000000001',
  },
  paymentMethod: 'cod',
};
const ship = (over: object) => ({
  ...base,
  shippingAddress: { ...(base.shippingAddress as object), ...over },
});

/** One changed value per part of the request that is the shopper's wish. */
const WISHES: Record<string, Partial<CheckoutIntent>> = {
  shippingAddress: { shippingAddress: { address1: '9 Other St' } },
  billingAddress: { billingAddress: { address1: '9 Other St' } },
  paymentMethod: { paymentMethod: 'paymob' },
  notes: { notes: 'Ring the bell' },
  deliveryDate: { deliveryDate: '2027-01-05' },
  deliveryWindowId: { deliveryWindowId: 'evening' },
  couponCode: { couponCode: 'TEN' },
  pointsToRedeem: { pointsToRedeem: 100 },
  useWallet: { useWallet: true },
};
/**
 * Not a wish: the total is a guard (Ruling P07-1), language and SMS consent do not change the order, and `customerNotes` repeats
 * the shopper's text that `notes` already carries, so a changed note is still another request.
 */
const NOT_WISHES = ['expectedTotal', 'locale', 'smsOptIn', 'customerNotes'];

describe('checkoutIntentText', () => {
  it('knows every field of the order request: a new one must be put on one of the two lists', () => {
    expect([...Object.keys(WISHES), ...NOT_WISHES].sort()).toEqual(
      Object.keys(createOrderSchema.shape).sort()
    );
  });

  it.each(Object.entries(WISHES))('a change of %s is another request', (_name, change) => {
    expect(checkoutIntentText({ ...base, ...change })).not.toBe(checkoutIntentText(base));
  });

  it.each([
    ['spaces and Arabic digits', ship({ address1: '  ١ Test   St' })],
    ['the spelling of the phone', ship({ phone: '+20 100 000 0001' })],
    ['an empty field instead of none', { ...ship({ address2: '' }), notes: '', useWallet: false }],
  ])('%s is the same request', (_name, same) => {
    expect(checkoutIntentText(same)).toBe(checkoutIntentText(base));
  });

  it('the street line written in the other language is the same address, another building is not', () => {
    const en = ship({ street: 'Nasr', building: '5', address1: 'Nasr, Building 5' });
    const ar = ship({ street: 'Nasr', building: '5', address1: 'Nasr، مبنى 5' });
    const other = ship({ street: 'Nasr', building: '6', address1: 'Nasr, Building 5' });
    expect(checkoutIntentText(ar)).toBe(checkoutIntentText(en));
    expect(checkoutIntentText(other)).not.toBe(checkoutIntentText(en));
  });
});

describe('checkoutReplayVerdict', () => {
  const prior = { customerId: 'c1', requestHash: 'a', shippingAddress: { address1: 'X' } };
  const now = { customerId: 'c1', requestHash: 'a', paymentMethod: 'cod' };

  it('compares the customer first, then the fingerprint', () => {
    expect(checkoutReplayVerdict(prior, now)).toBe('same');
    expect(checkoutReplayVerdict(prior, { ...now, requestHash: 'b' })).toBe('changed');
    expect(checkoutReplayVerdict(prior, { ...now, customerId: null })).toBe('other-customer');
    expect(checkoutReplayVerdict({ ...prior, customerId: null }, now)).toBe('other-customer');
  });

  it('an order without a fingerprint is compared by its own address and payment method', () => {
    const old = { shippingAddress: { address1: '1 A' }, manualHold: true };
    const again = { requestHash: 'b', shippingAddress: { address1: '1 A' }, paymentMethod: 'cod' };
    expect(checkoutReplayVerdict(old, again)).toBe('same');
    expect(checkoutReplayVerdict(old, { ...again, shippingAddress: { address1: '2 A' } })).toBe(
      'changed'
    );
    expect(checkoutReplayVerdict(old, { ...again, paymentMethod: 'paymob' })).toBe('changed');
    // paid from the wallet: no method was recorded, so none is compared
    expect(checkoutReplayVerdict({ ...old, manualHold: false, paid: true }, again)).toBe('same');
  });

  it('a refusal tells another customer nothing about the order', () => {
    expect(checkoutConflictDetails('changed', '1001')).toEqual({
      reason: 'changed',
      orderNumber: '1001',
    });
    expect(checkoutConflictDetails('other-customer', '1001')).toEqual({ reason: 'other-customer' });
  });
});
