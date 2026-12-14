/**
 * The product name a merchant reads in the admin's language: Arabic UI shows `nameAr` (falling back to
 * the English name when no Arabic one exists), English UI shows `name`. One helper for every list that
 * renders a product, so an Arabic admin never mixes English names into Arabic screens.
 */
export function productLabel(
  p: { name?: string | null; nameAr?: string | null } | null | undefined,
  locale: string
): string {
  if (!p) return '';
  // Whitespace-only names are not a name: fall back instead of rendering a blank (the Arabic name arrives from
  // an import that can leave "  " behind).
  const en = p.name?.trim() || '';
  const ar = p.nameAr?.trim() || '';
  return locale === 'ar' ? ar || en : en || ar;
}
