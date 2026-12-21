import { orderLineVariantTitle } from '@ebda/shared';

const legacySizeLabels = new Map([
  ['small', 'صغير'],
  ['medium', 'متوسط'],
  ['large', 'كبير'],
]);

/** Translate a standalone legacy size on the shopper's order page, not a merchant's custom title. */
export function shopperVariantTitle(
  item: Parameters<typeof orderLineVariantTitle>[0],
  ar: boolean
): string | null {
  const title = orderLineVariantTitle(item, ar);
  return ar && title && !item.variantNameAr
    ? (legacySizeLabels.get(title.trim().toLowerCase()) ?? title)
    : title;
}
