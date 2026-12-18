/**
 * QA 2026-12-14 (Amelia): the refund email of a CASH ON DELIVERY order said "Refund Requested ... submitted to the payment provider ...
 * original payment method within 5-10 business days". The wording now follows HOW THE REFUND WAS GIVEN (the refund's own method), never what
 * the order was paid with: a COD order refunded by bank transfer must not say "no card or bank is involved". Provider refunds keep the
 * provider wording.
 */
import { describe, it, expect } from 'vitest';
import { orderRefundedTemplate as t } from '@api/services/email-templates/order-refunded';
import { refundHowOf } from '@api/lib/refund-methods';

const base = {
  customerName: 'Sara',
  orderNumber: 'ORD-1',
  refundAmount: 50000,
  orderTotal: 50000,
  currency: 'EGP',
} as never;
const how = (refundHow: string) => ({ ...(base as object), refundHow }) as never;

describe('refund email wording follows the refund method', () => {
  it('cash: recorded, the store or courier hands the cash back, no provider, no 5-10 days (EN + AR)', () => {
    const en = t.en(how('cash'));
    expect(t.subject.en(how('cash'))).toBe('Refund recorded — Order #ORD-1');
    expect(en).toContain('The store (or the courier) returns the cash');
    expect(en).not.toMatch(
      /payment provider|submitted to the|5–10|business days|original payment method|no card or bank/
    );
    const ar = t.ar(how('cash'));
    expect(t.subject.ar(how('cash'))).toContain('اتسجّل استرداد');
    expect(ar).toContain('كاش');
    expect(ar).not.toMatch(/5–10|أيام عمل|بنكك|طريقة الدفع/);
  });

  it('a COD order refunded by BANK TRANSFER says it is sent to the bank / InstaPay, never "no card or bank" or "cash"', () => {
    const en = t.en(how('bank'));
    expect(en).toContain('sends it to your bank account or InstaPay');
    expect(en).not.toMatch(/no card or bank|returns the cash|payment provider|5–10/);
    const ar = t.ar(how('bank'));
    expect(ar).toContain('حسابك البنكي أو إنستاباي');
    expect(ar).not.toMatch(/كاش|5–10|أيام عمل/);
  });

  it('an unknown method on a cash-on-delivery order is neutral: the shop will say', () => {
    expect(t.en(how('unknown'))).toContain('The shop will contact you about how you get it back');
    expect(t.en(how('unknown'))).not.toMatch(/no card or bank|returns the cash|5–10/);
    expect(t.ar(how('unknown'))).toContain('المتجر هيتواصل معاك');
  });

  it('provider (and an unset method) keep the provider wording and the 5-10 days', () => {
    for (const d of [how('provider'), base]) {
      expect(t.subject.en(d)).toBe('Refund Requested — Order #ORD-1');
      expect(t.en(d)).toContain('submitted to the');
      expect(t.en(d)).toContain('5–10 business days');
      expect(t.ar(d)).toContain('5–10 أيام عمل');
    }
  });

  it('a refund that went only to the wallet keeps the wallet wording even on a cash method', () => {
    const walletOnly = { ...(how('cash') as object), walletAmount: 50000 } as never;
    expect(t.subject.en(walletOnly)).toBe('Refund Requested — Order #ORD-1');
  });
});

describe('refundHowOf: the method is the refund own, not the order payment', () => {
  it('maps each refund method, whatever the order was paid with', () => {
    expect(refundHowOf('bank_transfer', 'cod')).toBe('bank');
    expect(refundHowOf('cash', 'cod')).toBe('cash');
    expect(refundHowOf('cash', 'paymob')).toBe('cash');
    expect(refundHowOf('store_credit', 'cod')).toBe('store_credit');
    expect(refundHowOf('original', 'paymob')).toBe('provider');
    expect(refundHowOf('original', 'cod')).toBe('provider');
    expect(refundHowOf('manual', 'paymob')).toBe('unknown');
  });
  it('no method: unknown on a cash-on-delivery order, the old provider wording elsewhere', () => {
    expect(refundHowOf(undefined, 'cod')).toBe('unknown');
    expect(refundHowOf(undefined, 'cash_on_delivery')).toBe('unknown');
    expect(refundHowOf(undefined, 'paymob')).toBeUndefined();
    expect(refundHowOf(undefined, undefined)).toBeUndefined();
  });
});
