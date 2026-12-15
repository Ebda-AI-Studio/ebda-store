import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Register row 3470 item 17: cart (loyalty / wallet) and the WhatsApp-consent checkboxes were 16-24 px with no 44 px row. */
const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('checkout / cart checkbox rows are 44 px tall with a 24 px box', () => {
  const summary = read('apps/web/src/app/checkout/OrderSummary.tsx');
  it('the loyalty and wallet rows are min-h-11 labels with a 24 px box', () => {
    for (const key of ['loyalty.enabled', 'wallet.enabled']) {
      const at = summary.indexOf(`checked={${key}}`);
      expect(at).toBeGreaterThan(0);
      expect(summary.slice(at - 140, at)).toContain('<label className="flex min-h-11 ');
      expect(summary.slice(at, at + 700)).toContain('h-6 w-6');
    }
  });
  it('the WhatsApp marketing consent box is 24 px inside its min-h-11 row', () => {
    const src = read('apps/web/src/app/checkout/CheckoutClient.tsx');
    const at = src.indexOf('data-whatsapp-marketing-optin');
    expect(at).toBeGreaterThan(0);
    const block = src.slice(at, at + 900);
    expect(block).toContain('min-h-11');
    expect(block).toContain('h-6 w-6');
    expect(block).not.toContain('h-4 w-4');
  });
});
