// @vitest-environment jsdom
/** The Arabic "new return" window showed the English product name and "250.00 EGP" (live test, 2026-12-22). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({
  useT: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));

import { RefundLinesPicker } from './RefundLinesPicker';
import type { RefundQuote } from './useOrderRefundQuote';

const quote = {
  coversWholeOrder: false,
  lines: [
    {
      orderItemId: 'l1',
      productId: 'p1',
      name: 'Cotton scarf',
      nameAr: 'كوفية قطن',
      unitPrice: 25000,
      quantity: 1,
      remaining: 1,
      trackInventory: false,
      bundleGroupId: null,
    },
  ],
} as unknown as RefundQuote;

const show = (lang: 'ar' | 'en') => {
  document.documentElement.lang = lang;
  return render(
    <RefundLinesPicker idPrefix="t" quote={quote} currency="EGP" value={{}} onChange={() => {}} />
  ).container.textContent;
};

afterEach(() => {
  cleanup();
  document.documentElement.lang = '';
});

describe('refund and return lines', () => {
  it('names the product and the currency in Arabic', () => {
    const text = show('ar');
    expect(text).toContain('كوفية قطن');
    expect(text).toContain('"currency":"ج.م"');
    expect(text).not.toContain('Cotton scarf');
  });

  it('stays English in English', () => {
    const text = show('en');
    expect(text).toContain('Cotton scarf');
    expect(text).toContain('"currency":"EGP"');
  });

  it('every refund dialog writes the currency through currencyLabel', () => {
    const root = join(__dirname, '../..');
    const orders = 'app/stores/[id]/orders/[orderId]/_components';
    for (const file of [
      'components/refund/RefundLinesPicker.tsx',
      'app/stores/[id]/returns/_components/NewReturnModal.tsx',
      `${orders}/PartialRefundButton.tsx`,
      `${orders}/RefundButton.tsx`,
    ]) {
      const src = readFileSync(join(root, file), 'utf8');
      expect(src, file).toContain('currencyLabel(');
      expect(src, file).not.toMatch(/currency: quote\.currency|currency=\{quote\.currency\}/);
    }
  });
});
