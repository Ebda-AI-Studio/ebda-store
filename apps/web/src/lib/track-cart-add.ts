import { REGION, catalogueItemId, fromMinor } from '@ebda/shared';
import { trackAddToCart } from '../components/MarketingPixels';

/**
 * THE one place the AddToCart pixel is fired from. Call it only after a CONFIRMED add (a failed add must report
 * nothing). Money stays integer minor units everywhere else; it becomes major units only here, at the pixel boundary.
 * CartContext (addItem / addBundle) and the wishlist pages (which call the cart API directly) are its callers: no
 * component calls trackAddToCart itself.
 */
export function trackConfirmedAdd(p: {
  productId: string;
  variantId?: string | null;
  name: string;
  /** unit price, integer minor units */
  priceMinor: number;
  quantity: number;
}): void {
  trackAddToCart({
    // THE catalogue item id: the variant's id, else the product's - what the Google/Meta/TikTok feed `id` is
    contentId: catalogueItemId({ productId: p.productId, variantId: p.variantId }),
    contentName: p.name,
    quantity: p.quantity,
    value: fromMinor(p.priceMinor) * p.quantity,
    currency: REGION.currency,
  });
}

export function trackConfirmedBundleAdd(p: {
  bundleId: string;
  name: string;
  /** unit price, integer minor units; omitted when the caller has none */
  priceMinor?: number;
  quantity: number;
}): void {
  trackAddToCart({
    contentId: p.bundleId,
    contentName: p.name,
    quantity: p.quantity,
    value: p.priceMinor === undefined ? undefined : fromMinor(p.priceMinor) * p.quantity,
    currency: REGION.currency,
  });
}
