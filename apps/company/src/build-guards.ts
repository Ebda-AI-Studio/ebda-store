/**
 * Build guards for the built pages (Ahmad review 2026-11-30): exactly one social-links group per page, no chip frame, and no <img> inside the products band.
 * The last one carries the foundation rule "company pages never use demo-store screenshots" (DESIGN.md "Product visuals", Ruling STORE-IPHONE-1). It is keyed on the
 * section id, and a home page without that section is an error, so a renamed class can no longer switch the guard off.
 */
export function pageIssues(path: string, html: string): string[] {
  const out: string[] = [];
  const n = (html.match(/<nav class="ebda-social"/g) ?? []).length;
  if (n !== 1) out.push(`${path}: expected exactly one social-links group, found ${n}`);
  if (html.includes('ebda-social-chip'))
    out.push(`${path}: social chip frame is banned (bare glyphs only)`);
  const band = /<section\b[^>]*\bid="products"[^>]*>[\s\S]*?<\/section>/.exec(html)?.[0];
  if (!band && (path === '/' || path === '/en/'))
    out.push(`${path}: the products band (section id="products") is missing`);
  if (band && /<(?:img|picture|source|video)\b/.test(band))
    out.push(`${path}: the products band must not contain <img>`);
  return out;
}
