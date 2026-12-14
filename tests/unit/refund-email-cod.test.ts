/**
 * QA 2026-12-14 (Amelia): the refund email of a CASH ON DELIVERY order said "Refund Requested ... submitted to the payment provider ...
 * original payment method within 5-10 business days". A COD refund has no provider: the store records it and the cash goes back through
 * the store or the courier. Card / wallet refunds keep the provider wording.
 */
import { describe, it, expect } from 'vitest';
import { orderRefundedTemplate as t } from '@api/services/email-templates/order-refunded';

const base = {
  customerName: 'Sara',
  orderNumber: 'ORD-1',
  refundAmount: 50000,
  orderTotal: 50000,
  currency: 'EGP',
} as never;
const cod = { ...(base as object), cashOnDelivery: true } as never;

describe('refund email: cash on delivery', () => {
  it('says recorded (not requested), no provider, no 5-10 days, in English', () => {
    const body = t.en(cod);
    expect(t.subject.en(cod)).toBe('Refund recorded — Order #ORD-1');
    expect(body).toContain('recorded by the store');
    expect(body).toContain('the store (or the courier) returns the cash');
    expect(body).not.toMatch(
      /payment provider\s*\.|submitted to the|5–10|business days|original payment method/
    );
  });
  it('says the same in Egyptian Arabic', () => {
    const body = t.ar(cod);
    expect(t.subject.ar(cod)).toContain('اتسجّل استرداد');
    expect(body).toContain('كاش');
    expect(body).toContain('المندوب');
    expect(body).not.toMatch(/5–10|أيام عمل|بنكك|طريقة الدفع/);
  });
  it('card / wallet refunds keep the provider wording and the 5-10 days', () => {
    expect(t.subject.en(base)).toBe('Refund Requested — Order #ORD-1');
    expect(t.en(base)).toContain('submitted to the');
    expect(t.en(base)).toContain('5–10 business days');
    expect(t.ar(base)).toContain('5–10 أيام عمل');
  });
  it('a COD order refunded only to the wallet keeps the wallet wording (nothing outside it)', () => {
    const walletOnly = { ...(cod as object), walletAmount: 50000 } as never;
    expect(t.subject.en(walletOnly)).toBe('Refund Requested — Order #ORD-1');
  });
});
