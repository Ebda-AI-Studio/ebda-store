/**
 * Register row 3295 (first-client findings 5 and 13): the setup guide's product step must tell a merchant
 * moving from Shopify where to import and that photos stay linked to the old shop (they are not copied).
 */
import { describe, expect, it } from 'vitest';
import en from '../../apps/admin/src/i18n/messages/en.json';
import ar from '../../apps/admin/src/i18n/messages/ar.json';

type Msgs = { onboarding: { setupGuide: { items: { add_product: { desc: string } } } } };

describe('setup guide product step names the Shopify move', () => {
  it('en: points at the CSV import and warns photos stay linked', () => {
    const d = (en as unknown as Msgs).onboarding.setupGuide.items.add_product.desc;
    expect(d).toMatch(/Shopify/);
    expect(d).toMatch(/CSV/);
    expect(d).toMatch(/linked/);
  });
  it('ar: same three facts', () => {
    const d = (ar as unknown as Msgs).onboarding.setupGuide.items.add_product.desc;
    expect(d).toMatch(/شوبيفاي/);
    expect(d).toMatch(/CSV/);
    expect(d).toMatch(/مربوطة/);
  });
});
