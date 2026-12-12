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
  return (locale === 'ar' ? p.nameAr || p.name : p.name || p.nameAr) ?? '';
}
