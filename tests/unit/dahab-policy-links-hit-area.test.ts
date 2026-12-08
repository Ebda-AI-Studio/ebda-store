/**
 * Found 2026-12-08 (390 px, Arabic): the shipping and returns policy links on the product page are 22 px high text
 * links. Each needs an enlarged hit area (a ::before that grows the target to 44 px) like the other inline links.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(
  join(__dirname, '..', '..', 'apps', 'web', 'src', 'templates', 'dahab', 'ProductDetail.tsx'),
  'utf8'
);

describe('product page policy links have a 44 px target', () => {
  for (const href of ['p.shippingHref', 'p.returnsHref']) {
    it(`${href} link grows its hit area`, () => {
      const link = src.slice(src.indexOf(`<Link href={${href}}`)).split('>')[0];
      expect(link).toContain('before:absolute');
      expect(link).toMatch(/before:-inset-y-3/);
      expect(link).toContain('relative');
    });
  }
});
