/**
 * Review of #1503: the Drop look names Anton as its Latin display face, but the self-hosted face list was not regenerated, so
 * `look-head.ts` dropped the family silently and Drop's Latin headings fell back to the stack. Every family a look (or the
 * merchant font list) can name must have a self-hosted face, and every face must point at a file that is in the repo.
 * Fix a failure with `node scripts/fonts/self-host-look-fonts.mjs` and commit the result.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOOKS, LOOK_FONT_SPECS } from '@ebda/shared';
import { LOOK_FONT_FACES } from '../../apps/web/src/lib/look-font-faces.generated';

const ROOT = join(__dirname, '../..');

describe('self-hosted look fonts', () => {
  it('every family every look names (Arabic display, body, Latin display) has a self-hosted face', () => {
    const missing = LOOKS.flatMap(look =>
      Object.values(look.tokens.fonts)
        .filter(family => !(LOOK_FONT_FACES[family]?.length > 0))
        .map(family => `${look.id}: ${family}`)
    );
    expect(missing).toEqual([]);
  });

  it('every family the looks system can load (LOOK_FONT_SPECS) has one too', () => {
    const missing = Object.keys(LOOK_FONT_SPECS).filter(f => !(LOOK_FONT_FACES[f]?.length > 0));
    expect(missing).toEqual([]);
  });

  it('every face points at a woff2 that exists in apps/web/public/fonts/look', () => {
    const absent = Object.values(LOOK_FONT_FACES)
      .flat()
      .map(face => face.file)
      .filter(file => !existsSync(join(ROOT, 'apps/web/public/fonts/look', file)));
    expect(absent).toEqual([]);
  });

  it('Drop in particular: Anton is self-hosted with a latin face', () => {
    expect(LOOK_FONT_FACES.Anton?.some(f => f.subset === 'latin')).toBe(true);
  });
});
