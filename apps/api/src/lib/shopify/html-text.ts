/**
 * Shopify `body_html` -> plain text. The storefront renders `Product.description` as ESCAPED text with `whitespace-pre-line`
 * (ProductDetailClient.tsx), so HTML would show as visible tags and there is no sanitiser to keep: the importer flattens to
 * text. Block-level tags become line breaks, list items become "- " lines, `script`/`style`/`iframe`/`noscript` content is
 * dropped whole, every other tag is removed, entities are decoded, runs of blank lines collapse. Output is never HTML.
 */
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '-',
  hellip: '...',
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (
        !Number.isFinite(code) ||
        code < 32 ||
        code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff)
      )
        return '';
      return String.fromCodePoint(code);
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string | null | undefined, maxLength = 20_000): string {
  if (!html) return '';
  let s = html.slice(0, 500_000);
  // Dropped whole, content included. Linear: no nested quantifiers.
  s = s.replace(/<(script|style|iframe|noscript|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<li\b[^>]*>/gi, '\n- ');
  s = s.replace(/<br\s*\/?>|<\/(p|div|h[1-6]|ul|ol|tr|table|blockquote|section)\s*>/gi, '\n');
  s = s.replace(/<(p|div|h[1-6]|ul|ol|tr|table|blockquote|section)\b[^>]*>/gi, '\n');
  s = s.replace(/<[^>]*>/g, ''); // any other tag
  s = decodeEntities(s);
  // A decoded `&lt;script&gt;` is TEXT here (rendered escaped), so nothing to strip after decoding.
  s = s
    .replace(/[ \t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.length > maxLength ? s.slice(0, maxLength).trimEnd() : s;
}
