/**
 * The editor's "Choose image" list (G3 point 4). The store's prefix holds every stored object: each
 * upload has its three resized copies (`name.w480.webp`, `.w960.webp`, `.w1600.webp`) beside the
 * original, and a logo or icon brings its own sizes, so a list in key order showed four copies of
 * each and the logos first. The list shows each picture once (the original), pictures a shop is
 * built from (product, banner, category, page and builder pictures) before logos and icons, newest
 * first inside each group.
 */
import { isVariantKey } from '@ebda/shared';

export interface MediaListItem {
  key: string;
  url: string;
  size: number;
  lastModified: string | null;
}

const BRAND_FOLDERS = new Set(['logos', 'branding']);
/** Folders where the file name decides (an icon uploaded as `misc` or picked in the builder). */
const LOOSE_FOLDERS = new Set(['misc', 'builder']);
const BRAND_NAME = /(^|[\/_.-])(logo|icon|favicon|apple-touch)/i;

/** 1 for a logo or an icon (folder or file name says so), 0 for every other picture. */
export function mediaGroup(key: string): 0 | 1 {
  const [, , folder, ...rest] = key.split('/');
  if (folder && BRAND_FOLDERS.has(folder)) return 1;
  // a product, banner, category or page picture is never a logo, whatever it is called
  if (folder && !LOOSE_FOLDERS.has(folder)) return 0;
  return BRAND_NAME.test(rest.join('/')) ? 1 : 0;
}

export function orderMediaForPicker<T extends MediaListItem>(items: readonly T[]): T[] {
  return items
    .filter(i => !isVariantKey(i.key))
    .map((item, index) => ({ item, index, group: mediaGroup(item.key) }))
    .sort(
      (a, b) =>
        a.group - b.group ||
        (b.item.lastModified ?? '').localeCompare(a.item.lastModified ?? '') ||
        a.index - b.index
    )
    .map(x => x.item);
}
