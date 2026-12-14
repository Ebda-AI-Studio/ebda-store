import { BRAND } from '@ebda/shared';

/**
 * The name an MCP server announces in `initialize` (`serverInfo.name`), seen by every AI client. Built from BRAND, never
 * typed, so a rename of the product cannot leave the retired "force-*" form on the wire: `ebda-store-<slug>` for the shopper
 * server, `ebda-merchant-<slug>` for the merchant one (the server card already says `ebda-store-<slug>`).
 */
const productSlug = BRAND.product.nameEn.toLowerCase().replace(/[^a-z0-9]+/g, '-');

export const storeMcpServerName = (storeSlug: string) => `${productSlug}-${storeSlug}`;
export const merchantMcpServerName = (storeSlug: string) =>
  `${productSlug.replace(/-store$/, '')}-merchant-${storeSlug}`;
