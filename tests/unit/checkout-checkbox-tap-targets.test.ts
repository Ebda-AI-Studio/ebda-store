import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Register row 3470 item 17: cart (loyalty / wallet) and the WhatsApp-consent checkboxes were 16-24 px with no 44 px row. */
const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

// Row 738 (TapCheckbox): the box is drawn at 24 px inside a 44 px hit area, so the guard now asks for the component.
describe('checkout / cart checkbox rows are 44 px tall with a 24 px box', () => {
  const summary = read('apps/web/src/app/checkout/OrderSummary.tsx');
  it('the loyalty and wallet rows are min-h-11 labels with a 24 px box', () => {
    for (const key of ['loyalty.enabled', 'wallet.enabled']) {
      const at = summary.indexOf(`checked={${key}}`);
      expect(at).toBeGreaterThan(0);
      expect(summary.slice(at - 220, at)).toContain('<label className="flex min-h-11 ');
      // the box is the TapCheckbox (44 px hit area, 24 px drawn box), never a bare input again
      expect(summary.slice(at - 120, at)).toContain('<TapCheckbox');
    }
    expect(summary).not.toContain('type="checkbox"');
  });
  it('the WhatsApp marketing consent box is 24 px inside its min-h-11 row', () => {
    const src = read('apps/web/src/app/checkout/CheckoutClient.tsx');
    const at = src.indexOf('data-whatsapp-marketing-optin');
    expect(at).toBeGreaterThan(0);
    const block = src.slice(at, at + 900);
    expect(block).toContain('min-h-11');
    expect(block).toContain('<TapCheckbox');
    expect(block).not.toContain('type="checkbox"');
    expect(block).not.toContain('h-4 w-4');
  });
});
