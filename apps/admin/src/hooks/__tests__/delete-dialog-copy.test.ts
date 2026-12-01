import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import en from '../../i18n/messages/en.json';
import ar from '../../i18n/messages/ar.json';

/**
 * A delete dialog whose delete is followed by an Undo toast must not say "cannot be undone". The two screens that
 * call `undoableDelete` (categories, products list) own the dialog copy below; if a new screen adds an Undo, add it
 * to UNDOABLE so its copy is checked too.
 */
const read = (rel: string) => readFileSync(path.join(__dirname, '../..', rel), 'utf8');
const UNDOABLE = [
  {
    page: 'app/stores/[id]/categories/page.tsx',
    keys: (m: typeof en) => [m.categories.page.deleteConfirm],
  },
  {
    page: 'app/stores/[id]/products/page.tsx',
    keys: (m: typeof en) => [m.products.list.deleteModal.messageAfter],
  },
];
const NO_UNDO = /cannot be undone|can't be undone|مش هينفع تتراجع|لا يمكن التراجع/i;
const UNDO_HINT_EN = /undo/i;
const UNDO_HINT_AR = /تتراجع/;

describe('delete dialog copy matches the Undo toast', () => {
  for (const { page, keys } of UNDOABLE) {
    it(`${page} really offers an Undo`, () => {
      expect(read(page)).toContain('undoableDelete(');
    });
    it(`${page}: en dialog promises the undo, never "cannot be undone"`, () => {
      for (const s of keys(en)) {
        expect(s).not.toMatch(NO_UNDO);
        expect(s).toMatch(UNDO_HINT_EN);
      }
    });
    it(`${page}: ar dialog promises the undo, never "cannot be undone"`, () => {
      for (const s of keys(ar as unknown as typeof en)) {
        expect(s).not.toMatch(NO_UNDO);
        expect(s).toMatch(UNDO_HINT_AR);
      }
    });
  }

  it('product dialog has no stray space before the question mark', () => {
    const src = read('app/stores/[id]/products/_components/DeleteProductModal.tsx');
    expect(src).not.toMatch(/<\/strong>\s*\{' '\}/);
    expect(src).not.toMatch(/<\/strong> \{t\('messageAfter'\)\}/);
    expect(en.products.list.deleteModal.messageAfter.startsWith('?')).toBe(true);
    expect(ar.products.list.deleteModal.messageAfter.startsWith('؟')).toBe(true);
  });
});
