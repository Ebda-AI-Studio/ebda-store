/**
 * SLIP-SCAN-1 / QA 2026-12-14 (item 16): the barcode in the order-confirmed email must encode EXACTLY the printed order number: scanning
 * it types a code that maps back to the number the email prints (and that the order search opens), never a neighbour or a truncation.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scanCodeFor, orderNumberFromScanCode } from '@ebda/shared';
import { orderConfirmationTemplate } from '../../apps/api/src/services/email-templates/order-confirmation';

const NUMBERS = [
  'ORD-T5JK9Q-AB3XY', // current: two base36 fields
  'ORD-000000-00000',
  'ORD-ZZZZZZ-ZZZZZ',
  'ORD-1700000000123-0a1b2c3d', // legacy 13-digit ms + 8 hex: encoded as is
  'ORD-T5JK9QX-AB3XY', // 7 seconds-chars (from 2038): encoded as is
  '1043', // a manual number: encoded as is
];

describe('the email barcode encodes the printed order number', () => {
  for (const n of NUMBERS)
    it(`${n}: scan code maps back to the exact number`, () => {
      expect(orderNumberFromScanCode(scanCodeFor(n))).toBe(n);
    });

  it('the confirmation prints the same number the barcode is made for (heading and alt)', () => {
    const number = 'ORD-T5JK9Q-AB3XY';
    const bc = { url: 'https://cdn.example.test/b.png', width: 360, height: 120 };
    const html = orderConfirmationTemplate.en(
      {
        orderNumber: number,
        customerName: 'S',
        customerEmail: 's@example.test',
        items: [],
        subtotal: 100,
        shipping: 0,
        total: 100,
        currency: 'EGP',
        shippingAddress: { firstName: 'S', lastName: 'A' },
        barcode: bc,
      } as never,
      'S'
    );
    expect(html).toContain(`Order #${number}`);
    expect(html).toContain(`alt="Order number ${number}"`);
  });

  it('the sender renders the barcode from data.orderNumber itself, not a derived or reformatted value', () => {
    const src = readFileSync(
      join(__dirname, '../../apps/api/src/services/email.service.ts'),
      'utf8'
    );
    expect(src).toMatch(/kind: 'order',\s*number: data\.orderNumber,/);
  });
});
