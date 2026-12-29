/**
 * Percent-encode a URL path for a sitemap, one segment at a time.
 *
 * Why this exists (2026-12-29): the sitemap wrote product slugs into `<loc>` and into the hreflang alternates
 * verbatim. An Arabic slug then went out as raw UTF-8, which Google rejects and which a direct request answers 400
 * to, so those product pages could not be crawled. The storefront itself was fine: routing and slugs were never the
 * problem, only the URL the sitemap published.
 *
 * Rules, each of them a test:
 *  - every non-ASCII character is encoded, so the whole URL is ASCII;
 *  - `/` stays `/` (the path is split first, so a separator is never encoded);
 *  - an already-encoded `%XX` is NOT encoded again into `%25XX`: the segment is decoded before it is encoded, so
 *    `%D9%85` stays `%D9%85` rather than becoming `%25D9%2585`;
 *  - a plain ASCII slug is returned byte-identical, so every URL that worked before is unchanged;
 *  - a segment that is not valid percent-encoding (a literal `%`, for instance) is treated as literal text and its
 *    `%` is encoded, because guessing there would publish a wrong URL;
 *  - an unpaired UTF-16 surrogate is dropped rather than thrown on: `encodeURIComponent` raises `URIError` for one,
 *    and this runs inside the sitemap's page loop, so one bad slug would 500 that merchant's whole sitemap.
 */
export function encodeUrlPath(path: string): string {
  return path.split('/').map(encodeUrlPathSegment).join('/');
}

/**
 * Drop unpaired UTF-16 surrogates. `encodeURIComponent` throws `URIError` on one, and a lone surrogate is not a
 * character a Postgres text column can hold either, so it is not part of a real slug; the sitemap stays valid and
 * the rest of the merchant's URLs still publish. A genuine pair (an emoji in a slug, say) is kept and encoded.
 */
function stripLoneSurrogates(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    out += text[i];
  }
  return out;
}

function encodeUrlPathSegment(segment: string): string {
  if (segment === '') return segment;
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // Not valid percent-encoding: encode the text as it stands.
    decoded = segment;
  }
  return encodeURIComponent(stripLoneSurrogates(decoded));
}
