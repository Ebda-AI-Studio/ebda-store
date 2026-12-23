/**
 * The shopper's current cart: this session's, or their own when signed in, the most recently touched first (ties: the
 * smaller id). Two lookups, each through its own index. One `OR` of both made SQLite walk and sort every cart of the shop.
 */
export async function currentCart<T extends { id: string; updatedAt: Date }>(
  find: (who: { sessionId: string } | { customerId: string }) => PromiseLike<T | null>,
  sessionId: string,
  customerId?: string
): Promise<T | null> {
  // Asked together: neither lookup waits for the other.
  const found = await Promise.all([
    find({ sessionId }),
    ...(customerId ? [find({ customerId })] : []),
  ]);
  let current: T | null = null;
  for (const cart of found) {
    if (!cart) continue;
    const newer = current ? +cart.updatedAt - +current.updatedAt : 1;
    if (!current || newer > 0 || (newer === 0 && cart.id < current.id)) current = cart;
  }
  return current;
}
