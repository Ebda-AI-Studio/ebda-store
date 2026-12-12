import { LOOK_FONT_FACES } from '../../web/src/lib/look-font-faces.generated';
import type { Locale } from './site';

/**
 * The one typeface (DS-FONT-1), served from our own address: the files the storefront already carries. From Google the weights arrived one by
 * one after the first paint, and the Arabic headline jumped between two and three lines (layout shift 0.13 to 0.16 on a phone).
 */
const weightOf = (css: string) => css.match(/font-weight: (\d+)/)?.[1] ?? '';
// pq-allow(unused-export): apps/company/scripts/build.ts imports it (copies the files, writes the rules); the guard does not read scripts/
export const FONT_FACES = LOOK_FONT_FACES['IBM Plex Sans Arabic'].filter(f =>
  ['400', '500', '600'].includes(weightOf(f.css))
);

/** Text and headline weight of the page's own script, asked for before the stylesheet is read. */
export const fontPreloads = (l: Locale) =>
  FONT_FACES.filter(
    f => f.subset === (l === 'ar' ? 'arabic' : 'latin') && weightOf(f.css) !== '500'
  )
    .map(
      f =>
        `<link rel="preload" href="/fonts/look/${f.file}" as="font" type="font/woff2" crossorigin>`
    )
    .join('');
