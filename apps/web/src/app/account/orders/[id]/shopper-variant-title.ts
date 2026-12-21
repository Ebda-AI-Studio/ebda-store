const legacySizeLabels = new Map([
  ['small', 'صغير'],
  ['medium', 'متوسط'],
  ['large', 'كبير'],
]);

/** Translate a standalone legacy size on the shopper's order page, not a merchant's custom title. */
export function shopperVariantTitle(
  title: string | null,
  ar: boolean,
  variantNameAr?: string | null
): string | null {
  return ar && title && !variantNameAr
    ? (legacySizeLabels.get(title.trim().toLowerCase()) ?? title)
    : title;
}
