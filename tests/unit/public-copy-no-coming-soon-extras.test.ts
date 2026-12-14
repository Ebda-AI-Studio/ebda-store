import { describe, expect, it } from 'vitest';
import { BRAND } from '../../packages/shared/src/brand';
import { FACTS, publicProducts } from '../../packages/shared/src/foundation/facts';

/**
 * Public-copy rule (Ahmad 2026-11-11, CLAUDE.md "Public copy"; controller #21 ruling under DRAIN-NO-FEATURES-1, 2026-12-02): "coming soon" is
 * for exactly five products: Ebda CRM, Ebda ERP, Ebda Invites, Ebda Ads and Ebda Quote Studio. Nothing else is announced as coming. This
 * replaces the earlier "CRM and ERP only" form of this guard (COMING-SOON-CRM-ERP-1), which contradicted the CLAUDE.md line of the same date.
 *
 * The one list lives in the foundation `facts` module (`products` with `status: 'soon'` and `announce: true`). The Store's `BRAND.comingProducts`
 * (nav, 404, coming-soon pages) may carry any subset of it and nothing outside it; wiring the other three into those surfaces is the facts-wiring
 * PRs (docs/plans/2026-12-01-content-one-source.md), not this guard.
 */
const FIVE = ['crm', 'erp', 'invites', 'ads', 'quote-studio'];

describe('coming soon is exactly the five named products', () => {
  it('the facts module announces exactly the five, each with an en and ar blurb', () => {
    const soon = FACTS.products.filter(p => p.status === 'soon' && p.announce);
    expect(soon.map(p => p.id)).toEqual(FIVE);
    for (const p of soon) {
      expect(p.blurbEn.length, p.id).toBeGreaterThan(0);
      expect(p.blurbAr.length, p.id).toBeGreaterThan(0);
    }
    expect(publicProducts().map(p => p.id)).toEqual(['store', 'chat', ...FIVE]);
  });

  it('BRAND.comingProducts holds only products from the five, in the same names', () => {
    expect(BRAND.comingProducts.length).toBeGreaterThan(0);
    for (const c of BRAND.comingProducts) {
      expect(FIVE, c.id).toContain(c.id);
      const f = FACTS.products.find(p => p.id === c.id)!;
      expect([c.nameEn, c.nameAr], c.id).toEqual([f.nameEn, f.nameAr]);
    }
  });

  it('a live product is never in the coming-soon list', () => {
    const live = FACTS.products.filter(p => p.status === 'live').map(p => p.id);
    for (const c of BRAND.comingProducts) expect(live).not.toContain(c.id);
  });

  it('negative control: a sixth product would be caught', () => {
    expect([...FIVE, 'marketplace']).not.toEqual(
      FACTS.products.filter(p => p.status === 'soon' && p.announce).map(p => p.id)
    );
  });
});
