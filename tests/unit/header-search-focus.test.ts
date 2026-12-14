/**
 * QA 2026-12-14: opening the storefront header search left the field unfocused (typing went nowhere). The field is always mounted and
 * only hidden/collapsed, so React's `autoFocus` never fires when it opens: both headers must focus it from an effect on open.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) =>
  readFileSync(join(__dirname, '../../apps/web/src/templates', f), 'utf8');

describe('header search focuses its field when it opens', () => {
  it('dahab header', () => {
    const src = read('dahab/Header.tsx');
    expect(src).not.toMatch(/autoFocus=\{searchOpen\}/);
    expect(src).toMatch(/if \(searchOpen\) searchInputRef\.current\?\.focus\(\)/);
    expect(src).toContain('ref={searchInputRef}');
  });
  it('base header', () => {
    const src = read('base/Header.tsx');
    expect(src).not.toMatch(/autoFocus=\{isSearchOpen\}/);
    expect(src).toMatch(/if \(isSearchOpen\) dropdownSearchRef\.current\?\.focus\(\)/);
    expect(src).toContain('ref={dropdownSearchRef}');
  });
});
