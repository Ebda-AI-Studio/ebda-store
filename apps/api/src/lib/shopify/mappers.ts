import { slugify } from '@ebda/shared';
import { parsePriceCell } from '../../services/price-cell';
import { htmlToText } from './html-text';
import { importerUrlProblem } from './url-rules';
import type { ShopifyCollection, ShopifyPage, ShopifyProduct } from './schemas';

/**
 * Pure mappers: Shopify public JSON -> Ebda-shaped drafts. No I/O, no clock, no store scope: the writer (PR 2) owns slug
 * collisions, SKU collisions, plan limits and the database. Everything here is deterministic and tested on fixtures.
 *
 * Rules (plan 2026-11-30-shopify-clone.md): draft only; money is integer minor units parsed by `parsePriceCell` (never
 * rounded, 3 decimals is a skip); a price in a currency other than EGP is KEPT as typed and the product is flagged
 * `PRICE_CURRENCY_MISMATCH` (no conversion, ever); stock is unknown (only a boolean is public).
 */

/** Shopify allows 100 variants and 3 options per product. */
export const MAX_VARIANTS = 100;
// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export const MAX_IMAGES_PER_PRODUCT = 30;
export const MAX_TAGS = 30;
const MAX_TAG_LENGTH = 50;
const SLUG_MAX = 80;

const ARABIC_SCRIPT = /[؀-ۿ]/;

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export type SkipReason =
  | 'NO_VARIANTS'
  | 'VARIANT_LIMIT'
  | 'PRICE_INVALID'
  | 'PRICE_NEGATIVE'
  | 'PRICE_AMBIGUOUS_DECIMALS'
  | 'PRICE_TOO_MANY_DECIMALS'
  | 'PRICE_REQUIRED';

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export type ProductFlag =
  | 'PRICE_CURRENCY_MISMATCH'
  | 'CURRENCY_UNKNOWN'
  | 'STOCK_UNKNOWN'
  | 'SLUG_ADJUSTED'
  | 'ZERO_PRICE'
  | 'COMPARE_AT_DROPPED'
  | 'IMAGES_TRUNCATED'
  | 'IMAGE_URL_REJECTED'
  | 'OPTIONS_DROPPED';

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export interface MappedVariant {
  sourceId: string;
  title: string;
  /** Option values in option-axis order (same order as `MappedProduct.options`). */
  optionValues: string[];
  sku: string | null;
  barcode: string | null;
  price: number;
  compareAtPrice: number | null;
  weightKg: number | null;
  imageSrc: string | null;
  /** The only public stock signal. Never a quantity. */
  availableAtSource: boolean | null;
}

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export interface MappedProduct {
  sourceId: string;
  sourceHandle: string;
  name: string;
  nameAr: string | null;
  slug: string;
  description: string;
  descriptionAr: string | null;
  /** Lowest variant price, minor units of the SOURCE currency (see flags). */
  price: number;
  compareAtPrice: number | null;
  sku: string | null;
  barcode: string | null;
  weightKg: number | null;
  status: 'draft';
  /** Category hint from `product_type` (collections are the primary category source). */
  productType: string | null;
  tags: string[];
  options: Array<{ name: string; values: string[] }>;
  /** Empty for a single "Default Title" product: it is just the product, no option or variant rows. */
  variants: MappedVariant[];
  images: Array<{ src: string; position: number; alt: string | null }>;
  flags: ProductFlag[];
}

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export type MapProductResult =
  | { ok: true; product: MappedProduct }
  | { ok: false; reason: SkipReason; detail: string };

/** https URLs only: `javascript:`, `data:`, `http:` and anything unparsable are rejected. `//cdn...` is made https. */
// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export function safeImageUrl(raw: string | null | undefined): string | null {
  const t = (raw ?? '').trim();
  if (!t) return null;
  try {
    const u = new URL(t.startsWith('//') ? `https:${t}` : t);
    // https, no credentials, default port, never one of our own hosts (the importer's rules, also applied to every redirect hop)
    if (importerUrlProblem(u)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export function normalizeTags(tags: ShopifyProduct['tags']): string[] {
  const list = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(',') : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of list) {
    const v = t.trim();
    const key = v.toLowerCase();
    if (!v || v.length > MAX_TAG_LENGTH || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** The Ebda slug for a Shopify handle: same slugifier as products everywhere (keeps Arabic letters). Collisions are the writer's. */
function slugForHandle(handle: string, title: string, sourceId: string): string {
  const h = slugify(decodeSafe(handle), { max: SLUG_MAX });
  if (h) return h;
  const t = slugify(title, { max: SLUG_MAX });
  return t || `product-${sourceId}`;
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// pq-allow(unused-export): called by the product writer in the next PR; unit-tested here
export function mapProduct(
  raw: ShopifyProduct,
  ctx: { currency: string | null }
): MapProductResult {
  if (raw.variants.length === 0)
    return { ok: false, reason: 'NO_VARIANTS', detail: 'product has no variants' };
  if (raw.variants.length > MAX_VARIANTS) {
    return {
      ok: false,
      reason: 'VARIANT_LIMIT',
      detail: `${raw.variants.length} variants (max ${MAX_VARIANTS})`,
    };
  }
  const flags = new Set<ProductFlag>(['STOCK_UNKNOWN']);
  if (ctx.currency === null) flags.add('CURRENCY_UNKNOWN');
  else if (ctx.currency !== 'EGP') flags.add('PRICE_CURRENCY_MISMATCH');

  const priced: Array<{ price: number; compare: number | null }> = [];
  for (const v of raw.variants) {
    const p = parsePriceCell(v.price, { required: true, label: 'price' });
    if (!p.ok) return { ok: false, reason: p.code, detail: p.message };
    const price = p.minor as number;
    let compare: number | null = null;
    const c = parsePriceCell(v.compare_at_price ?? '', { label: 'compare_at_price' });
    if (c.ok && c.minor !== null && c.minor > price) compare = c.minor;
    else if (!c.ok || (c.minor !== null && c.minor !== 0 && c.minor <= price))
      flags.add('COMPARE_AT_DROPPED');
    priced.push({ price, compare });
  }

  const defaultOnly =
    raw.variants.length === 1 &&
    raw.options.length <= 1 &&
    (raw.options[0]?.values ?? ['Default Title']).every(
      x => x.trim().toLowerCase() === 'default title'
    );

  // Option axes: names come from `options[]` (position order), values from option1..3 on each variant.
  let options: MappedProduct['options'] = [];
  let variants: MappedVariant[] = [];
  if (!defaultOnly) {
    const axes = raw.options.slice(0, 3).map(o => o.name.trim());
    if (raw.options.length > 3) flags.add('OPTIONS_DROPPED');
    const cols = [0, 1, 2].slice(0, axes.length);
    options = axes.map(name => ({ name, values: [] as string[] }));
    variants = raw.variants.map((v, idx) => {
      const vals = cols.map(i =>
        ((i === 0 ? v.option1 : i === 1 ? v.option2 : v.option3) ?? '').trim()
      );
      vals.forEach((val, i) => {
        if (val && !options[i].values.includes(val)) options[i].values.push(val);
      });
      return {
        sourceId: v.id,
        title: vals.filter(Boolean).join(' / ') || (v.title ?? '').trim() || `Variant ${idx + 1}`,
        optionValues: vals,
        sku: clean(v.sku),
        barcode: clean(v.barcode),
        price: priced[idx].price,
        compareAtPrice: priced[idx].compare,
        weightKg: gramsToKg(v.grams),
        imageSrc: safeImageUrl(v.featured_image?.src),
        availableAtSource: v.available ?? null,
      };
    });
  }

  const first0 = raw.variants[0];
  const prices = priced.map(p => p.price);
  const lowest = Math.min(...prices);
  const lowestIdx = prices.indexOf(lowest);
  if (lowest === 0) flags.add('ZERO_PRICE');

  const images: MappedProduct['images'] = [];
  const seen = new Set<string>();
  const sorted = [...raw.images].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  for (const im of sorted) {
    const src = safeImageUrl(im.src);
    if (!src) {
      flags.add('IMAGE_URL_REJECTED');
      continue;
    }
    if (seen.has(src)) continue;
    if (images.length >= MAX_IMAGES_PER_PRODUCT) {
      flags.add('IMAGES_TRUNCATED');
      break;
    }
    seen.add(src);
    images.push({ src, position: images.length, alt: clean(im.alt) });
  }

  const name = raw.title.trim();
  const description = htmlToText(raw.body_html);
  const slug = slugForHandle(raw.handle, name, raw.id);
  if (slug !== raw.handle.trim().toLowerCase()) flags.add('SLUG_ADJUSTED');

  return {
    ok: true,
    product: {
      sourceId: raw.id,
      sourceHandle: raw.handle,
      name,
      nameAr: ARABIC_SCRIPT.test(name) ? name : null,
      slug,
      description,
      descriptionAr: description && ARABIC_SCRIPT.test(description) ? description : null,
      price: lowest,
      compareAtPrice: priced[lowestIdx].compare,
      sku: defaultOnly ? clean(first0.sku) : null,
      barcode: defaultOnly ? clean(first0.barcode) : null,
      weightKg: defaultOnly ? gramsToKg(first0.grams) : null,
      status: 'draft',
      productType: clean(raw.product_type),
      tags: normalizeTags(raw.tags),
      options,
      variants,
      images,
      flags: [...flags],
    },
  };
}

function clean(s: string | null | undefined): string | null {
  const t = (s ?? '').trim();
  return t === '' ? null : t;
}

function gramsToKg(g: number | null | undefined): number | null {
  return g && g > 0 ? g / 1000 : null;
}

interface MappedCollection {
  sourceId: string;
  sourceHandle: string;
  name: string;
  nameAr: string | null;
  slug: string;
  description: string;
  imageSrc: string | null;
  productsCount: number | null;
  /** Shopify's own system collections (`frontpage` = "Home page"): never become a category. */
  system: boolean;
}

const SYSTEM_COLLECTION_HANDLES = new Set(['frontpage', 'all']);

// pq-allow(unused-export): called by the import job in the next PR (collections); unit-tested here
export function mapCollection(raw: ShopifyCollection): MappedCollection {
  const name = raw.title.trim();
  return {
    sourceId: raw.id,
    sourceHandle: raw.handle,
    name,
    nameAr: ARABIC_SCRIPT.test(name) ? name : null,
    slug:
      slugify(decodeSafe(raw.handle), { max: SLUG_MAX }) ||
      slugify(name, { max: SLUG_MAX }) ||
      `collection-${raw.id}`,
    description: htmlToText(raw.description),
    imageSrc: safeImageUrl(raw.image?.src),
    productsCount: raw.products_count ?? null,
    system: SYSTEM_COLLECTION_HANDLES.has(raw.handle.trim().toLowerCase()),
  };
}

// pq-allow(unused-export): page writer lands in the pages PR; unit-tested here
export interface MappedPage {
  sourceId: string;
  sourceHandle: string;
  title: string;
  slug: string;
  /** Flattened text; PR 3 turns it into `Block[]`. */
  text: string;
}

// pq-allow(unused-export): called by the import job in the pages PR; unit-tested here
export function mapPage(raw: ShopifyPage): MappedPage {
  const title = raw.title.trim();
  return {
    sourceId: raw.id,
    sourceHandle: raw.handle,
    title,
    slug: slugify(decodeSafe(raw.handle), { max: 64 }) || `page-${raw.id}`,
    text: htmlToText(raw.body_html),
  };
}
