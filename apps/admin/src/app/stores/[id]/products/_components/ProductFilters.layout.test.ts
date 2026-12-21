import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Register FOUND 2026-12-15: at 390 px the category and 3D selects each took a row (search + 2 selects + status tabs). */
describe('product filters at phone width', () => {
  const src = readFileSync(new URL('./ProductFilters.tsx', import.meta.url), 'utf8');
  it('the two selects sit in one two-column row on a phone', () => {
    const wrap = /data-testid="filter-selects"\s+className=\{`([^`]*)`\}/.exec(src)?.[1] ?? '';
    expect(wrap).toContain('grid-cols-2');
    expect(wrap).toContain('w-full');
    expect(wrap).toContain('sm:flex');
  });
  it('both selects are inside that wrapper and can shrink', () => {
    const inner = src.slice(src.indexOf('data-testid="filter-selects"'));
    expect(inner.indexOf('filter-has-3d')).toBeGreaterThan(0);
    // the wrapper lets its direct selects shrink; each select keeps its plain FIELD_CLASSES (h-11, visible to the target-size gate)
    expect(src).toContain('[&>select]:min-w-0');
    expect((src.match(/className=\{FIELD_CLASSES\}/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
  it('every product status radio has a 44 px minimum width and height', () => {
    const pills = readFileSync(
      new URL('../../../../../components/StatusFilterPills.tsx', import.meta.url),
      'utf8'
    );
    expect(src).toMatch(/<StatusFilterPills\s/);
    const radio = /role="radio"[\s\S]*?className=\{`([^`]+)`\}/.exec(pills)?.[1] ?? '';
    expect(radio.split(/\s+/)).toContain('min-w-11');
    expect(pills).toMatch(/pillClassName = '[^']*\bmin-h-11\b/);
    expect(radio).toContain('${pillClassName}');
  });
});
