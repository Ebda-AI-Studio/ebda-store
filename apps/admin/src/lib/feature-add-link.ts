import { addonSkuForFeature } from '@ebda/shared';

/**
 * Where "add just this feature" goes on a lower-plan upgrade screen. Add-ons ARE sold (Ruling AI-ADDON-1, Ahmad
 * 2026-11-23): the purchase flow is the self-service add-ons page `/stores/:id/billing/addons?sku=...` (PR #775 stack).
 * Returns null for a feature that has no add-on SKU, so the caller hides the add-on CTA. This is the ONE function
 * BIZ-ALL-6 reserved for that swap (docs/rulings/BIZ-ALL-1.md); no caller changes.
 */
export function featureAddHref(storeId: string, featureKey: string): string | null {
  const sku = addonSkuForFeature(featureKey);
  return sku
    ? `/stores/${encodeURIComponent(storeId)}/billing/addons?sku=${encodeURIComponent(sku)}`
    : null;
}
