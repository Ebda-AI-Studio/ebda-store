/**
 * The two product reads the assistant needs by NAME and for the "which product" row: the store's own search and one product by id. The product service
 * is loaded on first use (it pulls in half the API; a turn that never names a product should not pay for it, and a test that mocks a neighbour does not
 * have to know about it).
 */
export async function searchProducts(
  storeId: string,
  query: string,
  limit: number
): Promise<{ products: Array<Record<string, unknown>>; total: number }> {
  const { ProductService } = await import('../services/product.service.js');
  const r = await ProductService.list(storeId, { search: query, limit });
  return { products: r.products as unknown as Array<Record<string, unknown>>, total: r.meta.total };
}
export async function productById(storeId: string, id: string): Promise<Record<string, unknown>> {
  const { ProductService } = await import('../services/product.service.js');
  return (await ProductService.getById(storeId, id)) as unknown as Record<string, unknown>;
}

export type VariantLine = {
  id: string;
  title: string | null;
  price: number | null;
  isActive: boolean;
};
/**
 * The variants of ONE product (id, title such as "Size 7", own price in piasters or null = sells at the product price). The product list does not carry them
 * (it loads only the count), so a search that must name a variant reads them here, for the few products it returns.
 */
export async function variantsOfProduct(
  storeId: string,
  productId: string
): Promise<VariantLine[]> {
  const { VariantService } = await import('../services/variant.service.js');
  const { readInStoreContext } = await import('../lib/store-scoped-read.js');
  const r = (await readInStoreContext(storeId, () =>
    VariantService.getProductVariants(storeId, productId)
  )) as { variants: Array<Record<string, unknown>> };
  return r.variants.map(v => ({
    id: String(v.id),
    title: typeof v.title === 'string' && v.title ? v.title : null,
    price: typeof v.price === 'number' ? v.price : null,
    isActive: v.isActive !== false,
  }));
}
