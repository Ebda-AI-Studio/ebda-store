/** Register 3519, seen in pictures at 1280: actions cut off, names cut shorter than before, the builder's tabs on two rows. */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) =>
  readFileSync(path.join(__dirname, '../../apps/admin/src', file), 'utf8');

describe('merchant tables and builder tabs at 1280', () => {
  it('every ebda- class the table pins its last column with has a style', () => {
    const table = read('components/mobile/DataTable.tsx');
    const css = read('styles/globals.css');
    for (const name of ['ebda-table-scroll', 'ebda-pin-end']) {
      expect(table).toContain(name);
      expect(css).toMatch(new RegExp(`^\\.${name} \\{`, 'm'));
    }
    expect(css).toMatch(/\.ebda-pin-end \{[^}]*position: sticky/);
  });

  it('a product name is shown whole, wrapping, so the other columns keep their place', () => {
    for (const file of [
      'app/stores/[id]/products/_components/ProductsTable.tsx',
      'app/stores/[id]/stock/inventory/page.tsx',
    ]) {
      const source = read(file);
      expect(source).toContain('md:min-w-40');
      expect(source).not.toMatch(/<SkuText\s+text=\{(displayName|productLabel\()/);
    }
  });

  // SHIRT-…-0001 and -0002 cut with an ellipsis look the same, on a phone and at 1280.
  it('a product code is never cut, at any width', () => {
    const cut = /\b(truncate|line-clamp-\d+|text-ellipsis|overflow-hidden|whitespace-nowrap)\b/;
    const classes = read('components/SkuText.tsx').match(/className=\{`([^`]*)`\}/)?.[1] ?? '';
    expect(classes).toContain('whitespace-normal');
    expect(classes).not.toMatch(cut);
    // nor may a list cut it through the classes it passes in
    for (const file of [
      'app/stores/[id]/products/_components/ProductsTable.tsx',
      'app/stores/[id]/stock/inventory/page.tsx',
    ]) {
      const use = read(file).match(/<SkuText[\s\S]*?\/>/)?.[0] ?? '';
      expect(use).toContain('text={');
      expect(use).not.toMatch(cut);
    }

    // an element with a cut class that renders a .sku inside it
    const cutSku =
      /<(\w+)\b[^<>]*\b(?:truncate|line-clamp-\d+|text-ellipsis)\b[^<>]*>(?:(?!<\/\1>)[\s\S])*?\.sku\b/;
    const src = path.join(__dirname, '../../apps/admin/src');
    const offenders = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter(file => file.endsWith('.tsx') && !file.includes('.test.'))
      .filter(file => cutSku.test(read(file)));
    expect(offenders).toEqual([]);
    // the search palette shows the code as the second line of a product row
    expect(read('components/CommandPalette.tsx')).not.toMatch(
      /className="[^"]*\btruncate\b[^"]*">\{item\.sub\}/
    );
  });

  it('the activity log stacks each row on a phone instead of running off the card', () => {
    const page = read('app/stores/[id]/activity/page.tsx');
    expect(page).toMatch(/<thead className="hidden [^"]*md:table-header-group"/);
    expect(page).toContain('block border-t border-border align-top md:table-row');
    expect(page.match(/<td className="block [^"]*md:table-cell/g)).toHaveLength(4);
  });

  it('the builder tabs take less padding, so four Arabic labels fit on one row', () => {
    expect(read('app/stores/[id]/builder/_components/BuilderEditor.tsx')).toContain(
      "className: 'my-1 flex-1 !px-1.5'"
    );
  });
});
