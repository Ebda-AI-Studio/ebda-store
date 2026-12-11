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
  return s.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z]{1,10});/gi, (m, e: string) => {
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

const DROPPED = new Set(['script', 'style', 'iframe', 'noscript', 'object', 'embed']);
const BLOCK = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'tr',
  'table',
  'blockquote',
  'section',
]);
const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isNameChar = (c: number) => isLetter(c) || (c >= 48 && c <= 57);

/**
 * ONE left-to-right pass: every index is visited a bounded number of times, so hostile input (the source URL is merchant-supplied,
 * the read cap is 500,000 characters) cannot cost more than linear time. The rules that used to be lazy regexes are now cursor
 * moves that never look back: an unclosed `<script>`/`<style>` or `<!--` swallows the rest of the input (as a browser does), and
 * a `<` with no later `>` is plain text, found once (`noMoreGt`) instead of rescanned per `<`.
 */
function stripTags(src: string): string {
  const out: string[] = [];
  const n = src.length;
  let i = 0;
  let textStart = 0;
  let noMoreGt = false;
  const flush = (to: number) => {
    if (to > textStart) out.push(src.slice(textStart, to));
  };
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt === -1) break;
    const c1 = src.charCodeAt(lt + 1);
    if (src.startsWith('<!--', lt)) {
      flush(lt);
      const end = src.indexOf('-->', lt + 4);
      if (end === -1) return out.join(''); // unclosed comment: the rest is comment
      out.push(' ');
      i = textStart = end + 3;
      continue;
    }
    const closing = c1 === 47; // '/'
    const nameAt = lt + (closing ? 2 : 1);
    if (c1 !== 33 && !isLetter(src.charCodeAt(nameAt))) {
      i = lt + 1; // a bare '<' is text
      continue;
    }
    if (noMoreGt) {
      i = lt + 1;
      continue;
    }
    const gt = src.indexOf('>', lt + 1);
    if (gt === -1) {
      noMoreGt = true; // no '>' anywhere after this point: every later '<' is text too
      i = lt + 1;
      continue;
    }
    let e = nameAt;
    while (e < gt && isNameChar(src.charCodeAt(e))) e++;
    const name = src.slice(nameAt, e).toLowerCase();
    flush(lt);
    if (!closing && DROPPED.has(name)) {
      // content dropped whole: find the matching close tag ONCE; none = the rest of the input is inside the element
      const close = new RegExp(`</${name}\\s*>`, 'gi');
      close.lastIndex = gt + 1;
      const m = close.exec(src);
      if (!m) return out.join('');
      out.push(' ');
      i = textStart = m.index + m[0].length;
      continue;
    }
    if (name === 'br') out.push('\n');
    else if (closing && BLOCK.has(name)) out.push('\n');
    else if (!closing && BLOCK.has(name)) out.push('\n');
    else if (!closing && name === 'li') out.push('\n- ');
    i = textStart = gt + 1;
  }
  flush(n);
  return out.join('');
}

export function htmlToText(html: string | null | undefined, maxLength = 20_000): string {
  if (!html) return '';
  let s = decodeEntities(stripTags(html.slice(0, 500_000)));
  // A decoded `&lt;script&gt;` is TEXT here (rendered escaped), so nothing to strip after decoding.
  s = s
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.length > maxLength ? s.slice(0, maxLength).trimEnd() : s;
}
