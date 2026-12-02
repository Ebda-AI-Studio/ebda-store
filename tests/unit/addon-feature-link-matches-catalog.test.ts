/**
 * The admin's "Add just this feature" link and the API's add-on catalog must sell the same features (Ruling AI-ADDON-1).
 * Ported from the superseded add-ons PRs (#788, #791, #797, #798), rewritten for main: the sellable set is now computed
 * (`addonFeatureKeys`), so the guard checks the link against the catalogue and against the never-sold list.
 */
import { describe, expect, it } from 'vitest';
import { NEVER_SOLD_FEATURES } from '@ebda/shared';
import { ADDON_CATALOG } from '@api/services/billing/addon-catalog';
import { featureAddHref } from '../../apps/admin/src/lib/feature-add-link';

const hrefFor = (sku: string) => `/stores/s%201/billing/addons?sku=${encodeURIComponent(sku)}`;

describe('featureAddHref vs the add-on catalogue', () => {
  const featureItems = Object.values(ADDON_CATALOG).filter(i => i.kind === 'feature');

  it('the catalogue sells at least one feature (the guard is not vacuous)', () => {
    expect(featureItems.length).toBeGreaterThan(0);
  });

  it('every feature the catalogue sells links to the add-ons page with its sku', () => {
    for (const item of featureItems) {
      expect(featureAddHref('s 1', item.featureKey!), item.sku).toBe(hrefFor(item.sku));
    }
  });

  it('a never-sold feature gets no link, so the button is hidden', () => {
    expect(NEVER_SOLD_FEATURES.size).toBeGreaterThan(0);
    for (const key of NEVER_SOLD_FEATURES) {
      expect(featureAddHref('s1', key), key).toBeNull();
    }
  });

  it('an unknown feature key gets no link', () => {
    expect(featureAddHref('s1', 'no.such.feature')).toBeNull();
  });
});
