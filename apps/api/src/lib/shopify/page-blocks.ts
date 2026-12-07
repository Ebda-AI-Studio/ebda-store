import { slugify } from '@ebda/shared';
import { htmlToText } from './html-text';

/**
 * Shopify page `body_html` -> the page blocks the storefront renders (`services/pages.service.ts` `Block[]`).
 * Pure. The text is flattened first (`htmlToText`: scripts dropped, tags removed, entities decoded), so a block can never carry
 * markup; unsupported structure becomes paragraphs. Lines starting "- " (how the flattener writes list items) become bullets.
 * Limits mirror the page routes' validator: paragraph 10,000 chars, bullet 2,000, at most 100 bullets and 200 blocks.
 */
export type PageBlock = { type: 'paragraph'; text: string } | { type: 'bullets'; items: string[] };

const MAX_BLOCKS = 200;

export function htmlToPageBlocks(html: string | null | undefined): PageBlock[] {
  const text = htmlToText(html, 200_000);
  if (!text) return [];
  const blocks: PageBlock[] = [];
  for (const chunk of text.split(/\n{2,}/)) {
    const lines = chunk
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean);
    let para: string[] = [];
    let bullets: string[] = [];
    const flushPara = () => {
      if (para.length) blocks.push({ type: 'paragraph', text: para.join('\n').slice(0, 10_000) });
      para = [];
    };
    const flushBullets = () => {
      if (bullets.length) blocks.push({ type: 'bullets', items: bullets.slice(0, 100) });
      bullets = [];
    };
    for (const line of lines) {
      if (line.startsWith('- ')) {
        flushPara();
        bullets.push(line.slice(2).slice(0, 2000));
      } else {
        flushBullets();
        para.push(line);
      }
    }
    flushPara();
    flushBullets();
    if (blocks.length >= MAX_BLOCKS) break;
  }
  return blocks.slice(0, MAX_BLOCKS);
}

/**
 * The slug a page gets: `StorePage` slugs are ASCII only (`^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`), so an Arabic handle cannot be
 * the slug. It becomes `page-<source id>` and the old URL is covered by a redirect row.
 */
export function pageSlugForHandle(handle: string, sourceId: string): string {
  let decoded = handle;
  try {
    decoded = decodeURIComponent(handle);
  } catch {
    /* keep the raw handle */
  }
  const ascii = decoded
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 58)
    .replace(/-+$/g, '');
  if (ascii) return ascii;
  const fallback = `page-${sourceId}`.toLowerCase().replace(/[^a-z0-9-]+/g, '');
  return fallback.slice(0, 63) || 'page';
}

/** The category slug for a collection handle (the same slugifier as products: Arabic letters kept). */
export function categorySlugForHandle(handle: string, sourceId: string): string {
  let decoded = handle;
  try {
    decoded = decodeURIComponent(handle);
  } catch {
    /* keep the raw handle */
  }
  return slugify(decoded, { max: 80 }) || `collection-${sourceId}`;
}

/** The handle as it appears in a visitor's URL after decoding: the key of the redirect row. */
export function decodedHandle(handle: string): string {
  try {
    return decodeURIComponent(handle);
  } catch {
    return handle;
  }
}
