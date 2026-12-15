/**
 * Taste re-audit P2-6 (S-04, nothing imitates function): the cart's "we accept" row once drew each method
 * in a bordered chip that read as a button and did nothing.
 * STOREFRONT-PAYMENT-LOGOS-1 shows each method as its real mark on a neutral plate. The rule that stays:
 * the row is information, so nothing in it may behave or look like a control (no button, link, handler,
 * focus stop, pointer cursor or hover state), and the old bordered text chip must not come back.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAYMENT_METHOD_MARKS } from '@ebda/shared';

const read = (file: string) =>
  readFileSync(join(__dirname, '../../apps/web/src/components', file), 'utf8');

describe('cart accepted-payment row is information, not controls (P2-6)', () => {
  const row = read('AcceptedPaymentBadges.tsx');
  const marks = read('PaymentIcons.tsx');

  it('the old bordered text chip is gone and each method goes through the shared mark', () => {
    expect(row).not.toContain('rounded-[var(--radius)] border border-input px-2.5');
    expect(row).not.toContain('border-foreground/20');
    expect(row).toContain('<PaymentMark');
  });

  it('neither the row nor the mark is interactive', () => {
    for (const src of [row, marks]) {
      expect(src).not.toMatch(/<(button|a|Link)\b/);
      expect(src).not.toMatch(/\bon(Click|KeyDown|Pointer\w*|Mouse\w*)=/);
      expect(src).not.toMatch(/tabIndex|role="button"|cursor-pointer|\bhover:|group-hover/);
    }
  });
});

describe('the cash-on-delivery mark does not say the method twice (QA 2026-12-14)', () => {
  it('its visible tile word is short, so the page text is not "Cash on delivery" + "Cash on Delivery"', () => {
    const cod = PAYMENT_METHOD_MARKS.cod;
    expect(cod.tile.toLowerCase()).not.toBe(cod.name.toLowerCase());
    expect(cod.tile.length).toBeLessThan(cod.name.length);
    expect(cod.tileAr).not.toBe(cod.nameAr);
  });
});
