// Which line of an order carried how much of its discount. A coupon or promotion may cover only some products (and never a
// bundle or a tier-priced line), but the order stores one discount figure: a return then spread it over every line and paid the
// discounted product back at more than it cost. Checkout writes the split here, as an order event marker like `stock_not_taken`,
// because the coupon's scope can be edited after the sale. No marker (an older order, or a discount over every line): the
// allocator spreads the discount over the base-priced lines as before. Integer piastres.
import { inScope } from '../../../shared/src/commerce/coupon-math';
import type { SyncSql } from './sync-sql';

const DISCOUNT_SPLIT_EVENT = 'discount_split';

/** `amount` over `weights`: whole piastres, sums to `amount`, no part above its weight while `amount` is within their total. */
function spread(amount: number, weights: number[]): number[] {
  const total = weights.reduce((s, w) => s + w, 0);
  if (amount <= 0 || total <= 0) return weights.map(() => 0);
  let seen = 0;
  let given = 0;
  return weights.map(w => {
    seen += w;
    const part = Math.floor((amount * seen) / total) - given;
    given += part;
    return part;
  });
}

export interface DiscountLine {
  orderItemId: string;
  productId: string;
  total: number;
  /** base-priced (a tier or group price never gets an order discount) */
  base: boolean;
  bundle: boolean;
}

/** Record the split when the discount does not cover every base-priced line. Called in the section that creates the order. */
export function recordDiscountSplit(
  db: SyncSql,
  a: {
    storeId: string;
    orderId: string;
    lines: DiscountLine[];
    /** the coupon or promotion discount, and the one it came from (no scope on it: every loose base-priced line) */
    primary: number;
    promotionId: string | null;
    couponId: string | null;
    /** points redeemed: over every line but the tier / group priced ones, on what the primary discount left */
    loyalty: number;
    now: number;
  }
): void {
  if (a.primary <= 0) return;
  const categoriesOf = (productId: string) =>
    db
      .all(
        `SELECT pc.category_id AS c FROM product_categories pc JOIN products p ON p.id = pc.product_id
          WHERE pc.product_id = ? AND p.store_id = ?`,
        [productId, a.storeId]
      )
      .map(r => r.c as string);
  const from = db.all(
    `SELECT scope_product_ids AS p, scope_category_ids AS c FROM ${a.promotionId ? 'promotions' : 'coupons'} WHERE id = ? AND store_id = ?`,
    [a.promotionId ?? a.couponId, a.storeId]
  )[0];
  const scope = {
    scopeProductIds: JSON.parse(String(from?.p ?? '[]')) as string[],
    scopeCategoryIds: JSON.parse(String(from?.c ?? '[]')) as string[],
  };
  const scoped = scope.scopeProductIds.length > 0 || scope.scopeCategoryIds.length > 0;
  const loose = a.lines.map(l => l.base && !l.bundle);
  let covered = a.lines.map(
    (l, i) =>
      loose[i] &&
      (!scoped ||
        inScope({ productId: l.productId, categoryIds: categoriesOf(l.productId) }, scope))
  );
  // an admin order may override the scope rule: the coupon then covers every loose base-priced line
  if (!covered.some(Boolean)) covered = loose;
  if (a.lines.every((l, i) => covered[i] || !l.base)) return;
  const primary = spread(
    a.primary,
    a.lines.map((l, i) => (covered[i] ? l.total : 0))
  );
  const loyalty = spread(
    a.loyalty,
    a.lines.map((l, i) => (l.base ? l.total - primary[i] : 0))
  );
  db.run(
    'INSERT INTO order_events (id, store_id, order_id, from_status, to_status, actor_id, metadata, created_at) VALUES (?, ?, ?, NULL, ?, NULL, ?, ?)',
    [
      crypto.randomUUID(),
      a.storeId,
      a.orderId,
      DISCOUNT_SPLIT_EVENT,
      JSON.stringify({
        items: a.lines.map((l, i) => ({
          orderItemId: l.orderItemId,
          discount: primary[i] + loyalty[i],
        })),
      }),
      a.now,
    ]
  );
}

/** orderItemId -> the discount of the whole line; null when the order has no split, or one that no longer adds up to its discount. */
export function discountSplit(
  db: SyncSql,
  storeId: string,
  orderId: string
): Map<string, number> | null {
  const row = db.all(
    `SELECT e.metadata, o.discount FROM order_events e JOIN orders o ON o.id = e.order_id AND o.store_id = e.store_id
      WHERE e.store_id = ?1 AND e.order_id = ?2 AND e.to_status = ?3 LIMIT 1`,
    [storeId, orderId, DISCOUNT_SPLIT_EVENT]
  )[0];
  if (!row) return null;
  const items = (
    JSON.parse(String(row.metadata)) as { items: Array<{ orderItemId: string; discount: number }> }
  ).items;
  return items.reduce((s, i) => s + i.discount, 0) === Number(row.discount)
    ? new Map(items.map(i => [i.orderItemId, i.discount]))
    : null;
}
