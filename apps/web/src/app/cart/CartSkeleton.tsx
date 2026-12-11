/**
 * The cart page's own box, drawn before the browser's cart is known (CLS fix, storefront speed 3).
 *
 * The server cannot see a shopper's cart: it lives in localStorage. So the first paint used to be the
 * empty state, and the real cart replaced it ~1.2 s later, moving everything below by up to 800 px on a
 * phone (measured 0.0799 CLS on a real store at 390x844; 0.0047 on desktop, where the summary is a
 * column). This draws the cart's final box instead, so the swap changes pixels inside the box and not
 * the page around it.
 *
 * Deliberately static: no pulse, no shimmer. A shopper with a genuinely empty cart sees this for the
 * hydration beat and then the empty state, and a placeholder that draws the eye would make that flash
 * the thing they remember.
 *
 * The summary card mirrors `templates/base/OrderSummary` row for row (space-y-4 rows, the total row's
 * border-t + pt-5, the coupon block's mt-6, the CTA's mt-8 h-12) because that is the box the server's
 * delivery answer fills in. Dahab's card is a shade taller (p-6 sm:p-7, text-2xl heading), which the
 * `dahab` prop covers.
 */
export function CartSkeleton({
  dahab = false,
  coupons = false,
}: {
  dahab?: boolean;
  coupons?: boolean;
}) {
  const row = (
    <div className="flex items-center justify-between">
      <div className="h-4 w-20 rounded bg-muted" />
      <div className="h-4 w-16 rounded bg-muted" />
    </div>
  );
  return (
    <div className="mt-8 lg:grid lg:grid-cols-12 lg:gap-8" aria-hidden data-cart-skeleton="">
      {/* The heading and the item count the loaded cart shows above the grid: reserved here so the
          rows below do not move when they arrive. */}
      <div className="lg:col-span-8">
        <div className="mb-6 space-y-2">
          <div className="h-9 w-48 rounded bg-muted" />
          <div className="h-5 w-28 rounded bg-muted" />
        </div>
        <div className="flex gap-4 rounded-xl border bg-card p-4 shadow-sm">
          <div className="h-28 w-28 shrink-0 rounded-[var(--radius)] bg-muted sm:h-32 sm:w-32" />
          <div className="flex flex-1 flex-col gap-2">
            <div className="h-5 w-3/4 rounded bg-muted" />
            <div className="h-4 w-24 rounded bg-muted" />
            <div className="mt-auto flex items-center justify-between">
              <div className="h-11 w-28 rounded-lg bg-muted" />
              <div className="h-6 w-20 rounded bg-muted" />
            </div>
          </div>
        </div>
      </div>

      <div className="mt-8 lg:col-span-4 lg:mt-0">
        <div
          className={
            dahab
              ? 'rounded-[var(--radius)] border border-border bg-card p-6 sm:p-7'
              : 'rounded-[var(--radius)] border border-border bg-card p-6 shadow-sm'
          }
        >
          {dahab && <div className="h-8 w-40 rounded bg-muted" />}
          <div className={dahab ? 'mt-6 space-y-3' : 'space-y-4'}>
            {row}
            {row}
            <div className="flex items-baseline justify-between border-t border-border pt-5">
              <div className="h-5 w-24 rounded bg-muted" />
              <div className="h-6 w-24 rounded bg-muted" />
            </div>
          </div>
          {coupons && (
            <div className="mt-6">
              <div className="h-4 w-24 rounded bg-muted" />
              <div className="mt-2 flex gap-2">
                <div className="h-11 min-w-0 flex-1 rounded-lg bg-muted" />
                <div className="h-11 w-20 rounded-lg bg-muted" />
              </div>
            </div>
          )}
          <div className="mt-8 h-12 w-full rounded-[var(--radius)] bg-muted" />
        </div>
      </div>
    </div>
  );
}

export default CartSkeleton;
