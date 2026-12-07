# Shopify public storefront endpoints: measured facts (2026-12-07)

Input to the Shopify cloner (plan `2026-11-30-shopify-clone.md`). Measured by hand with `curl`, User-Agent
`EbdaStoreImporter/1`, about 1 request per 2 seconds, on public storefronts that serve their own catalogue to any visitor.
Two large US stores (names kept out of the repo) plus one small Egyptian store were read; numbers below are what was seen, not
what Shopify promises. One burst of 30 `meta.json` requests (all 200) was sent once; it proves nothing about limits and must
not be repeated: the importer paces at about 1 request/second per host.

## What is true

| Fact                                  | Measured                                                                                                                                                                                                                                                                  |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/meta.json`                          | 200 JSON on both US stores and the Egyptian store: `id`, `name`, `currency`, `country`, `domain`, `myshopify_domain`, `published_products_count`.                                                                                                                         |
| Currency source                       | `meta.json` `currency` (shop base currency). `cart_currency` cookie also appears on responses (set per request); a multi-currency store may price differently per market: **unproven**, so a missing or odd value is UNKNOWN and blocks publishing. Never default to EGP. |
| `/products.json`                      | `limit` caps at 250 (`limit=300` returned 250). `page=N` works. An empty page is `{"products":[]}` (15 bytes) and ends the list. A 250-product page was 1.0 to 1.7 MB and took 1.0 to 1.4 s.                                                                              |
| Product fields                        | `id, title, handle, body_html, vendor, product_type, tags (array), options[], variants[], images[]`.                                                                                                                                                                      |
| Variant fields                        | `id, title, option1..3, sku, price ("130.00" string), compare_at_price (string or null), grams, available (boolean), featured_image (object or null), position`.                                                                                                          |
| Stock                                 | **No quantity is public** (`inventory_quantity` absent on every variant). Only `available: true/false`.                                                                                                                                                                   |
| Images                                | `id, src, position, width, height, variant_ids`. **No `alt`.** Host was always `cdn.shopify.com`.                                                                                                                                                                         |
| Single-variant products               | One variant, option `Title` = `Default Title`.                                                                                                                                                                                                                            |
| `/collections.json`                   | `limit=250`, `page=N` work. Fields `id, title, handle, description (plain text), image, products_count`. No `body_html`. `products_count` is present. Shopify system collection `frontpage` ("Home page") is listed.                                                      |
| `/collections/<handle>/products.json` | Works, same product shape, full products (942 KB for a 129-product collection). Membership therefore costs one paged request per collection, with large bodies.                                                                                                           |
| `/pages.json`                         | Default 30 per page; `limit=250` returned 49; `page=2` works. Fields `id, title, handle, body_html`. Exposed on both US stores. Policies (`/policies/<name>`) are NOT in it.                                                                                              |
| Hidden / blocked                      | Of 7 hosts tried, 3 refused `products.json` to a non-browser UA (403 or 404). So the cloner can fail per store: the CSV path stays the fallback.                                                                                                                          |
| Same data on `myshopify` host         | `<shop>.myshopify.com` served the same JSON without redirect. Idempotency is keyed on `meta.json` `id`, not on the pasted host.                                                                                                                                           |
| robots.txt                            | Default Shopify robots did not disallow `products.json`, `collections.json`, `pages.json`.                                                                                                                                                                                |
| Prices                                | Always 2-decimal strings on the stores read. A 3-decimal currency (KWD) would be refused by `parsePriceCell` as ambiguous.                                                                                                                                                |
| HTML                                  | `body_html` is HTML; on the stores read it contained no script or iframe, but the importer never trusts that.                                                                                                                                                             |

## Decisions that follow

1. **Descriptions are flattened to text.** The storefront renders `Product.description` as escaped text with
   `whitespace-pre-line` (`ProductDetailClient.tsx`), so HTML would show as tags and no sanitiser is needed or kept.
   (The CSV importer stores raw `Body (HTML)` verbatim, so a CSV import shows visible tags.)
2. **Currency**: `meta.json` currency, upper-cased, 3 letters, else unknown. Non-EGP and unknown flag every product
   (`PRICE_CURRENCY_MISMATCH` / `CURRENCY_UNKNOWN`); amounts are kept as typed, never converted.
3. **Stock is unknown**: the mapper keeps only the `available` boolean; the writer decides defaults (plan Q5).
4. **Collections**: skip `frontpage`/`all` (system) and collections with `products_count` 0; membership by paging each
   remaining collection, capped.
5. **Pagination**: `limit=250&page=N` until an empty page, hard ceiling 40 pages. Pages and collections the same way.
6. **Parsing is per item** (`safeParse` each product): one malformed product is a skip with a reason, never a failed run.
7. **Source identity** is `meta.json` `id`; the pasted host is only where to fetch.
8. **Arabic handles** (`منتج-جديد`) are valid and appear raw in the JSON; the product slugifier keeps Arabic letters, so
   the slug equals the handle. A handle that cannot become a slug falls back to the title, then `product-<id>`.

## Not measured (say so in the PR)

Password-protected store (no real one found), a store with more than one page of pages, rate-limit ceiling (1 request/second
is assumed safe), multi-currency Markets pricing, headless storefronts.
