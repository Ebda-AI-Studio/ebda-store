import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FIELD_CLASSES } from '@/components/ui/tokens';
import { narrowField } from '../AreaRateEditor';

/**
 * Register 3416 (finding 17): the «apply fee to all areas» boxes were stacked over the full width. FIELD_CLASSES carries
 * `w-full`; a later `w-24` loses to it in the generated CSS, so the row never sat on one line.
 */
describe('delivery fee boxes keep their 96 px width', () => {
  const src = readFileSync(new URL('../AreaRateEditor.tsx', import.meta.url), 'utf8');

  it('the base field class is full width, which is why a trailing w-24 cannot work', () => {
    expect(FIELD_CLASSES).toContain('w-full');
  });

  it('no fee box appends w-24 to FIELD_CLASSES any more', () => {
    expect(src).not.toMatch(/FIELD_CLASSES\} w-24/);
  });

  it('the narrow variant swaps the width instead of adding a second one', () => {
    const narrow = narrowField(FIELD_CLASSES, 'w-24');
    expect(narrow).toContain('w-24');
    expect(narrow).not.toContain('w-full');
    expect(
      (src.match(/narrowField\(FIELD_CLASSES, 'w-24'\)/g) ?? []).length
    ).toBeGreaterThanOrEqual(8);
  });
});
