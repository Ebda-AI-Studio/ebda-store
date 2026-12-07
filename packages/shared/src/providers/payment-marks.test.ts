import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROVIDER_LOGOS } from './logos';
import {
  PAYMENT_METHOD_MARKS,
  paymentMarkAsset,
  resolvePaymentMethodCode,
  type PaymentMethodCode,
} from './payment-marks';

const apps = resolve(__dirname, '../../../../apps');
const codes = Object.keys(PAYMENT_METHOD_MARKS) as PaymentMethodCode[];

describe('payment method marks', () => {
  it('never lists a gateway as a way to pay', () => {
    for (const gateway of ['paymob', 'kashier', 'geidea']) {
      expect(Object.keys(PAYMENT_METHOD_MARKS)).not.toContain(gateway);
      expect(Object.values(PAYMENT_METHOD_MARKS).map(m => m.logo)).not.toContain(gateway);
    }
  });

  it('only points at logos that exist in the provider registry', () => {
    for (const m of Object.values(PAYMENT_METHOD_MARKS)) {
      if (m.logo) expect(PROVIDER_LOGOS[m.logo]?.asset).toBeTruthy();
    }
  });

  it.each(codes.filter(c => PAYMENT_METHOD_MARKS[c].logo))(
    '%s is served from the storefront as a byte-identical copy of the admin file',
    code => {
      const web = paymentMarkAsset(code) as string;
      expect(web.startsWith('/payment-marks/')).toBe(true);
      const copy = resolve(apps, 'web/public', `.${web}`);
      const adminAsset = PROVIDER_LOGOS[PAYMENT_METHOD_MARKS[code].logo as string].asset as string;
      const source = resolve(apps, 'admin/public', `.${adminAsset}`);
      expect(existsSync(copy)).toBe(true);
      expect(readFileSync(copy).equals(readFileSync(source))).toBe(true);
    }
  );

  it('methods without an official file keep a lettered tile (no asset)', () => {
    for (const c of ['card', 'meeza', 'wallet', 'valu', 'cod'] as const) {
      expect(paymentMarkAsset(c)).toBeNull();
    }
  });

  it('every served file is documented in the storefront SOURCES.md', () => {
    const doc = readFileSync(resolve(apps, 'web/public/payment-marks/SOURCES.md'), 'utf8');
    for (const c of codes) {
      const a = paymentMarkAsset(c);
      if (a) expect(doc).toContain(a.replace('/payment-marks/', ''));
    }
  });

  it('resolves checkout option ids to the method, never to a gateway mark', () => {
    expect(resolvePaymentMethodCode('paymob:meeza')).toBe('meeza');
    expect(resolvePaymentMethodCode('paymob:valu')).toBe('valu');
    expect(resolvePaymentMethodCode('fawry:payatfawry')).toBe('payatfawry');
    expect(resolvePaymentMethodCode('fawry')).toBe('payatfawry');
    expect(resolvePaymentMethodCode('kashier')).toBe('card');
    expect(resolvePaymentMethodCode('geidea')).toBe('card');
    expect(resolvePaymentMethodCode('instapay')).toBe('instapay');
    expect(resolvePaymentMethodCode('cod')).toBe('cod');
    expect(resolvePaymentMethodCode('mystery')).toBeNull();
  });
});
