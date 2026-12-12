import { PIECES } from './storefront';

// pq-allow(unused-export): read by tests/unit/company-site.test.ts, which pins the list
export const STORE_PHOTOS = new Set(
  ['window-1024', 'window-2048', 'ring-silver-1024', ...PIECES.map(p => p.photo)].map(
    n => `/storefront/${n}.webp`
  )
);

/**
 * Build guards for the built pages (Ahmad review 2026-11-30): exactly one social-links group per page, no chip frame, and only product photos in the products band.
 * The last one carries the foundation rule "company pages never use demo-store screenshots" (DESIGN.md "Product visuals", Ruling STORE-IPHONE-1). It is keyed on the
 * section id, and a home page without that section is an error, so a renamed class can no longer switch the guard off.
 */
// pq-allow(unused-export): the only consumer is scripts/build.ts (a build entry, not scanned as source)
export function pageIssues(path: string, html: string): string[] {
  const out: string[] = [];
  const n = (html.match(/<nav class="ebda-social"/g) ?? []).length;
  if (n !== 1) out.push(`${path}: expected exactly one social-links group, found ${n}`);
  if (html.includes('ebda-social-chip'))
    out.push(`${path}: social chip frame is banned (bare glyphs only)`);
  const band = /<section\b[^>]*\bid="products"[^>]*>[\s\S]*?<\/section>/.exec(html)?.[0];
  if (!band && (path === '/' || path === '/en/'))
    out.push(`${path}: the products band (section id="products") is missing`);
  // Controller decision 2026-12-07: merchandise photos inside a store built in HTML are allowed (labelled demo + AI-generated), by exact file name; a screenshot is not.
  for (const tag of band?.match(/<(?:img|picture|source|video)\b[^>]*>/g) ?? [])
    for (const m of tag.matchAll(/\bsrc(?:set)?="([^"]+)"/g))
      for (const u of m[1].split(',').map(s => s.trim().split(/\s+/)[0]))
        if (!STORE_PHOTOS.has(u))
          out.push(`${path}: ${u} is not one of the demo store's product photos`);
  return out;
}
