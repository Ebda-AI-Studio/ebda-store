import { z } from 'zod';

/**
 * Strict-where-it-matters schemas for the PUBLIC Shopify storefront JSON (shapes measured 2026-12-07, see
 * docs/ebda/research/shopify-public-endpoints.md). Unknown keys are dropped (Shopify adds fields); the fields the importer
 * reads are validated. Products are parsed ONE BY ONE by the client, so one malformed product is a skipped item, never a
 * failed run.
 */

const idSchema = z
  .union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)])
  .transform(String);
/** Money as Shopify prints it: a decimal string ("130.00"). Parsed to piasters by the mapper, never here. */
const moneyString = z.string().max(32);

export const shopifyMetaSchema = z.object({
  id: idSchema,
  name: z.string().max(300),
  currency: z.string().max(8).nullable().optional(),
  domain: z.string().max(253).nullable().optional(),
  myshopify_domain: z.string().max(253).nullable().optional(),
  published_products_count: z.number().int().nonnegative().nullable().optional(),
  country: z.string().max(8).nullable().optional(),
});
export type ShopifyMeta = z.infer<typeof shopifyMetaSchema>;

const imageSchema = z.object({
  id: idSchema.optional(),
  src: z.string().max(2048),
  position: z.number().int().optional(),
  alt: z.string().max(1000).nullable().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  variant_ids: z.array(idSchema).optional(),
});

const variantSchema = z.object({
  id: idSchema,
  title: z.string().max(500).nullable().optional(),
  option1: z.string().max(500).nullable().optional(),
  option2: z.string().max(500).nullable().optional(),
  option3: z.string().max(500).nullable().optional(),
  sku: z.string().max(200).nullable().optional(),
  barcode: z.string().max(200).nullable().optional(),
  price: moneyString,
  compare_at_price: moneyString.nullable().optional(),
  grams: z.number().nonnegative().nullable().optional(),
  /** The only stock signal on the public feed: a boolean. Quantities are NOT public. */
  available: z.boolean().optional(),
  position: z.number().int().optional(),
  featured_image: z
    .object({ src: z.string().max(2048) })
    .nullable()
    .optional(),
});

export const shopifyProductSchema = z.object({
  id: idSchema,
  title: z.string().min(1).max(500),
  handle: z.string().min(1).max(255),
  body_html: z.string().max(500_000).nullable().optional(),
  product_type: z.string().max(255).nullable().optional(),
  vendor: z.string().max(255).nullable().optional(),
  /** An array on current storefronts; older ones sent a comma string. Both accepted. */
  tags: z
    .union([z.array(z.string()), z.string()])
    .nullable()
    .optional(),
  options: z
    .array(
      z.object({
        name: z.string().max(255),
        position: z.number().int().optional(),
        values: z.array(z.string()),
      })
    )
    .default([]),
  variants: z.array(variantSchema).min(1),
  images: z.array(imageSchema).default([]),
});
export type ShopifyProduct = z.infer<typeof shopifyProductSchema>;
export type ShopifyVariant = z.infer<typeof variantSchema>;

export const shopifyCollectionSchema = z.object({
  id: idSchema,
  title: z.string().min(1).max(500),
  handle: z.string().min(1).max(255),
  /** Plain text on the public feed (there is no `body_html` on collections). */
  description: z.string().max(100_000).nullable().optional(),
  image: z
    .object({ src: z.string().max(2048) })
    .nullable()
    .optional(),
  products_count: z.number().int().nonnegative().optional(),
});
export type ShopifyCollection = z.infer<typeof shopifyCollectionSchema>;

export const shopifyPageSchema = z.object({
  id: idSchema,
  title: z.string().min(1).max(500),
  handle: z.string().min(1).max(255),
  body_html: z.string().max(500_000).nullable().optional(),
});
export type ShopifyPage = z.infer<typeof shopifyPageSchema>;
