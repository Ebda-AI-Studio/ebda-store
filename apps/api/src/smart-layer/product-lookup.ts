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
