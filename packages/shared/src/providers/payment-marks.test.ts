import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PAYMENT_METHOD_MARKS,
  paymentMarkFile,
  resolvePaymentMethodCode,
  type PaymentMethodCode,
} from './payment-marks';

const apps = resolve(__dirname, '../../../../apps');
const codes = Object.keys(PAYMENT_METHOD_MARKS) as PaymentMethodCode[];
const withFile = codes.filter(c => PAYMENT_METHOD_MARKS[c].file);

describe('payment method marks', () => {
  it('never lists a gateway as a way to pay', () => {
    for (const gateway of ['paymob', 'kashier', 'geidea']) {
      expect(codes as string[]).not.toContain(gateway);
    }
  });

  it.each(withFile)('%s: the served file exists and is documented in SOURCES.md', code => {
    const f = paymentMarkFile(code)!;
    expect(f.src).toBe(`/payment-marks/${f.name}`);
    expect(existsSync(resolve(apps, 'web/public/payment-marks', f.name))).toBe(true);
    const doc = readFileSync(resolve(apps, 'web/public/payment-marks/SOURCES.md'), 'utf8');
    expect(doc).toContain(f.name);
  });

  it.each(withFile)('%s: a file that is also an admin logo is a byte-identical copy', code => {
    const f = paymentMarkFile(code)!;
    const admin = resolve(apps, 'admin/public/provider-logos', f.name);
    if (!existsSync(admin)) return;
    const web = resolve(apps, 'web/public/payment-marks', f.name);
    expect(readFileSync(web).equals(readFileSync(admin))).toBe(true);
  });

  it.each(withFile)('%s: the declared size is the real size of the file', code => {
    const f = paymentMarkFile(code)!;
    const bytes = readFileSync(resolve(apps, 'web/public/payment-marks', f.name));
    if (f.name.endsWith('.png')) {
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([f.width, f.height]);
    } else if (f.name.endsWith('.svg')) {
      const vb = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(bytes.toString('utf8'));
      expect([Math.round(Number(vb?.[1])), Math.round(Number(vb?.[2]))]).toEqual([
        f.width,
        f.height,
      ]);
    } else {
      expect(f.width / f.height).toBeGreaterThan(0);
    }
  });

  it('methods without an official file keep a lettered tile (no file)', () => {
    for (const c of ['card', 'wallet', 'valu', 'cod'] as const) {
      expect(paymentMarkFile(c)).toBeNull();
    }
  });

  it('Apple Pay is registered, drawn alone (it has its own outline) and never produced by a config badge', () => {
    expect(paymentMarkFile('applepay')?.plate).toBe(false);
    expect(resolvePaymentMethodCode('apple_pay')).toBe('applepay');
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
