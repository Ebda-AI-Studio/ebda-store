/**
 * Found 2026-12-08 (390 px, Arabic): the shipping and returns policy links on the product page are 22 px high text
 * links. Each needs an enlarged hit area (a ::before that grows the target to 44 px) like the other inline links.
 * The link is matched as written in the source, on one line or several (the formatter breaks the tag over lines).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(
  join(__dirname, '..', '..', 'apps', 'web', 'src', 'templates', 'dahab', 'ProductDetail.tsx'),
  'utf8'
);
/** The text line of these links is 22 px high at most. */
const LINE_PX = 22;

function openingTag(href: string): string {
  const m = src.match(new RegExp(`<Link\\s+href=\\{${href.replace('.', '\\.')}\\}[^>]*>`));
  expect(m, `a <Link href={${href}} ...> in ProductDetail.tsx`).not.toBeNull();
  return m![0];
}

describe('product page policy links have a 44 px target', () => {
  for (const href of ['p.shippingHref', 'p.returnsHref']) {
    it(`${href} link grows its hit area to 44 px`, () => {
      const tag = openingTag(href);
      expect(tag).toMatch(/\brelative\b/);
      expect(tag).toContain('before:absolute');
      expect(tag).toContain("before:content-['']");
      const inset = tag.match(/before:-inset-y-(\d+(?:\.\d+)?)/);
      expect(inset, 'a before:-inset-y-N class').not.toBeNull();
      const growPx = Number(inset![1]) * 4; // tailwind spacing: 1 = 4 px, on each side
      expect(LINE_PX + 2 * growPx).toBeGreaterThanOrEqual(44);
    });
  }
});
