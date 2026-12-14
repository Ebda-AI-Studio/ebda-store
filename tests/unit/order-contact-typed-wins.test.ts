/**
 * QA 2026-12-14 (Amelia): an order placed by a SIGNED-IN shopper showed the profile name and e-mail as customer and delivery contact
 * instead of what checkout typed, and the order's notices went to the profile address. The contact typed at checkout
 * (shippingAddress snapshot) must win for the order and every notice about it; the account only fills a blank.
 */
import { describe, it, expect } from 'vitest';
import { orderContact, checkoutContactOver } from '../../apps/api/src/lib/order-contact';

const profile = {
  id: 'u1',
  email: 'profile@example.test',
  firstName: 'Ahmed',
  lastName: 'Profile',
};

describe('the checkout-typed contact wins over the signed-in profile', () => {
  it('typed name and e-mail are used, not the profile', () => {
    const c = orderContact({
      customer: profile,
      shippingAddress: { firstName: 'Mona', lastName: 'Typed', email: 'Typed@Example.test' },
    });
    expect(c).toMatchObject({ email: 'typed@example.test', name: 'Mona Typed' });
  });

  it('a blank typed e-mail falls back to the profile address, a blank name to the profile name', () => {
    const c = orderContact({ customer: profile, shippingAddress: { email: '  ', firstName: '' } });
    expect(c).toMatchObject({ email: 'profile@example.test', name: 'Ahmed Profile' });
  });

  it('the phone typed at checkout wins over the profile phone (payment link, merchant notices); a blank one falls back', () => {
    const withPhone = { ...profile, phone: '01000000000' };
    expect(
      orderContact({ customer: withPhone, shippingAddress: { phone: ' 01111111111 ' } }).phone
    ).toBe('01111111111');
    expect(orderContact({ customer: withPhone, shippingAddress: { phone: '' } }).phone).toBe(
      '01000000000'
    );
    expect(orderContact({ customer: null, shippingAddress: {} }).phone).toBe('');
  });

  it('the merchant-side notice name is the order contact, not the profile (new order, payment success)', () => {
    expect(
      orderContact({ customer: profile, shippingAddress: { firstName: 'Mona', lastName: 'Typed' } })
        .name
    ).toBe('Mona Typed');
  });

  it('a typed first name replaces the profile name as a pair (no mixed-up person)', () => {
    const c = orderContact({ customer: profile, shippingAddress: { firstName: 'TEST' } });
    expect(c.name).toBe('TEST');
  });

  it('a guest order still reads the snapshot', () => {
    expect(
      orderContact({
        customer: null,
        shippingAddress: { firstName: 'G', lastName: 'Uest', email: 'g@example.test' },
      })
    ).toMatchObject({ email: 'g@example.test', name: 'G Uest' });
  });

  it('the admin read keeps the account id but shows the typed contact', () => {
    const shown = checkoutContactOver(profile, {
      firstName: 'Mona',
      lastName: 'Typed',
      email: 'typed@example.test',
    });
    expect(shown).toMatchObject({
      id: 'u1',
      email: 'typed@example.test',
      firstName: 'Mona',
      lastName: 'Typed',
    });
    expect(checkoutContactOver(null, { email: 'x@example.test' })).toBeNull();
  });
});
