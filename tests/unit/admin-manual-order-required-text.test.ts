/** Row 3837: the merchant's manual order has a field for a product's own text, sends it, and shows the refusal. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const page = readFileSync(
  join(__dirname, '../../apps/admin/src/app/stores/[id]/orders/new/page.tsx'),
  'utf8'
);

describe('manual order: a product with its own text', () => {
  it('asks for the text on a line added from search, both ways a line is added', () => {
    expect(page.match(/textField: textFieldOf\(/g)).toHaveLength(2);
  });
  // The quantity box carries `w-full`, so a row allowed to wrap gives it a line of its own.
  it('keeps the product row on one line, with the text field under it', () => {
    const start = page.indexOf('key={`${it.productId}-${it.variantId');
    const item = page.slice(start, page.indexOf('</li>', start));
    const rowEnd = item.indexOf('</div>');
    expect(start).toBeGreaterThan(-1);
    expect(item).toContain('<div className="flex items-center gap-3">');
    expect(item).not.toContain('flex-wrap');
    expect(item.indexOf('removeItem(')).toBeLessThan(rowEnd);
    expect(item.indexOf('it.textField &&')).toBeGreaterThan(rowEnd);
  });
  it('sends the typed text as the line note', () => {
    expect(page).toContain('{ note: it.text.trim() }');
  });
  it("shows the refusal in the server's own words", () => {
    expect(page).toContain("code.startsWith('PERSONALISATION_')");
  });
});
