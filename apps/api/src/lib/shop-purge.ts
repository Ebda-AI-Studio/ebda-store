import { deferAfterTenantCommit } from './after-tenant-commit';
import logger from './logger';
import { revalidateStorefront } from './revalidate-storefront';

/**
 * Drop ONE store's stored shop pages after a write that changes what they show (register G-SHOP part two). One call sends one
 * storefront purge: every cached answer of the store plus the `layout:<storeId>` tag, on its free address and its own domain.
 *
 * Runs after the request's transaction commits and NEVER rejects: the save has already happened, and a purge that cannot be sent
 * costs freshness, never the merchant's write. `extraTags` names other tagged storefront reads the same write changes
 * (`pages:<storeId>`, `shipping:<storeId>`). Every writer is listed in tests/unit/layout-cache-writers.test.ts.
 */
export async function purgeShopAfterWrite(
  storeId: string,
  extraTags: string[] = []
): Promise<void> {
  try {
    await deferAfterTenantCommit('shop.purge', async () => {
      const { bustStoreCachesById } = await import('../services/store.service.js');
      await bustStoreCachesById(storeId, extraTags);
    });
  } catch (err) {
    logger.warn({ err, storeId }, '[shop-purge] purge failed after a committed write');
  }
}

/** A write only product pages and cards show (a review, a product question): products, categories and bundles of this store. */
export async function purgeShopProducts(storeId: string): Promise<void> {
  try {
    await deferAfterTenantCommit('shop.purge-products', () => purgeShopProductsNow(storeId));
  } catch (err) {
    logger.warn({ err, storeId }, '[shop-purge] product purge failed after a committed write');
  }
}

/**
 * For rows already committed outside the request's transaction (a store's Durable Object): purge at once, so a later failure
 * or rollback cannot drop it. Never rejects, and purging twice is harmless.
 */
export async function purgeShopProductsNow(storeId: string): Promise<void> {
  try {
    const { invalidateStoreProductCaches } = await import('./public-cache.js');
    await invalidateStoreProductCaches(storeId);
  } catch (err) {
    logger.warn({ err, storeId }, '[shop-purge] product purge failed after a committed write');
  }
}

/** A delivery price: only the product page's stored search-engine data holds it (the chip and the cart ask live). */
export async function purgeShopShipping(storeId: string): Promise<void> {
  try {
    await deferAfterTenantCommit('shop.purge-shipping', async () =>
      revalidateStorefront({ tags: [`shipping:${storeId}`] })
    );
  } catch (err) {
    logger.warn({ err, storeId }, '[shop-purge] shipping purge failed after a committed write');
  }
}
