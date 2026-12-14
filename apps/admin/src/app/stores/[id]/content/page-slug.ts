import { PAGE_SLUG_REGEX, PROTECTED_PAGE_SLUGS, isProtectedPageSlug, slugify } from '@ebda/shared';

export { PAGE_SLUG_REGEX, PROTECTED_PAGE_SLUGS, isProtectedPageSlug };

/** Name-first: the merchant types a title in Arabic or English; the address is derived (the product slug rule, Arabic kept). */
export function slugFromTitle(title: string): string {
  const s = slugify(title, { max: 64 });
  return PAGE_SLUG_REGEX.test(s) ? s : '';
}
