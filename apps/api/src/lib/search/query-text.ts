import { normalizeArabicSearch } from '@ebda/shared';

/** Most characters of a query that are embedded (the same 100 the route caps the term at). */
export const QUERY_EMBED_MAX_CHARS = 100;

/**
 * Egyptian colloquial -> standard words, on ALREADY FOLDED tokens, with an optional one-letter clitic (ل ب و ف).
 * Measured on production bge-m3 (Ruling SEARCH-SEMANTIC-LIVE-3): «حاجة للبحر» tops at 0.41, «شيء للبحر» at 0.52;
 * «هدية لمراتي» 0.44, «هدية لزوجتي» 0.47. The model knows the standard word, not the dialect one.
 */
const COLLOQUIAL: Record<string, string> = {
  مراتي: 'زوجتي',
  مرتي: 'زوجتي',
  جوزي: 'زوجي',
  حاجه: 'شيء',
  حاجات: 'اشياء',
};
export function colloquialToMsa(folded: string): string {
  return folded
    .split(' ')
    .map(t => {
      if (COLLOQUIAL[t]) return COLLOQUIAL[t];
      const c = t.slice(0, 1);
      return 'لبوف'.includes(c) && COLLOQUIAL[t.slice(1)] ? c + COLLOQUIAL[t.slice(1)] : t;
    })
    .join(' ');
}

/** The exact text embedded for a query (and its cache key part): normalised, at most 100 chars. */
export function queryEmbedText(raw: string): string {
  return colloquialToMsa(normalizeArabicSearch(raw)).slice(0, QUERY_EMBED_MAX_CHARS).trim();
}
