/**
 * The cart page's own box, drawn before the browser's cart is known (CLS fix, storefront speed 3).
 *
 * The server cannot see a shopper's cart: it lives in localStorage. So the first paint used to be the
 * empty state, and the real cart replaced it ~1.2 s later, moving everything below by up to 800 px on a
 * phone (measured 0.0799 CLS on a real store at 390x844; 0.0047 on desktop, where the summary is a
 * column). This draws the cart's final box instead, so the swap changes pixels inside the box and not
 * the page around it.
 *
 * The whole fix is "same shape", so the rows below mirror the two summaries that exist, line for line:
 *   templates/base/OrderSummary   - no card chrome, dl space-y-4 text-sm, total row border-t pt-5,
 *                                   children in mt-6, CTA mt-8 h-12.
 *   templates/dahab/OrderSummary  - its own card (p-6 sm:p-7), text-2xl heading, dl mt-6 space-y-3,
 *                                   total row border-t pt-4, children mt-6, CTA mt-6.
 * Row heights are the real line boxes (text-sm 20px, text-lg 28px, text-base 24px, text-3xl 36px), not
 * arbitrary bars, because a placeholder that is 4 px short per row moves the page just as surely.
 *
 * Deliberately static: no pulse, no shimmer. A shopper with a genuinely empty cart sees this for the
 * hydration beat and then the empty state, and a placeholder that draws the eye would make that flash
 * the thing they remember.
 */
export function CartSkeleton({
  dahab = false,
  coupons = false,
  taxRow = false,
}: {
  dahab?: boolean;
  coupons?: boolean;
  /** This shop charges VAT, so the loaded summary always carries that row: reserve it here too. */
  taxRow?: boolean;
}) {
  const bar = 'rounded bg-muted';
  const row = (
    <div className="flex items-center justify-between">
      <div className={`h-5 w-20 ${bar}`} />
      <div className={`h-5 w-16 ${bar}`} />
    </div>
  );
  const totalRow = (
    <div className="flex items-baseline justify-between border-t border-border pt-5">
      <div className={`h-5 w-24 ${bar}`} />
      <div className={`h-7 w-24 ${bar}`} />
    </div>
  );
  const couponBlock = (
    <div className="mt-6">
      <div className={`h-5 w-24 ${bar}`} />
      <div className="mt-2 flex gap-2">
        <div className={`h-11 min-w-0 flex-1 rounded-lg ${bar}`} />
        <div className={`h-11 w-20 rounded-lg ${bar}`} />
      </div>
    </div>
  );
  const cta = <div className={`mt-8 h-12 w-full rounded-[var(--radius)] ${bar}`} />;

  return (
    <div className="mt-8 lg:grid lg:grid-cols-12 lg:gap-8" aria-hidden data-cart-skeleton="">
      <div className="lg:col-span-8">
        {/* The heading and the item count the loaded cart shows above the grid (text-3xl + text-base
            with mt-2 between them): reserved here so the rows below do not move when they arrive. */}
        <div className="mb-6">
          <div className={`h-9 w-48 ${bar}`} />
          <div className={`mt-2 h-6 w-28 ${bar}`} />
        </div>
        <div className="flex gap-4 rounded-xl border bg-card p-4 shadow-sm">
          <div className={`h-28 w-28 shrink-0 rounded-[var(--radius)] sm:h-32 sm:w-32 ${bar}`} />
          <div className="flex flex-1 flex-col gap-2">
            <div className={`h-5 w-3/4 ${bar}`} />
            <div className={`h-5 w-24 ${bar}`} />
            <div className="mt-auto flex items-center justify-between">
              <div className={`h-11 w-28 rounded-lg ${bar}`} />
              <div className={`h-6 w-20 ${bar}`} />
            </div>
          </div>
        </div>
      </div>

      <div className="mt-8 lg:col-span-4 lg:mt-0">
        {dahab ? (
          /* Dahab wraps the summary in its own card and leads with a text-2xl heading. */
          <div className="rounded-[var(--radius)] border border-border bg-card p-6 sm:p-7">
            <div className={`h-8 w-40 ${bar}`} />
            <div className="mt-6 space-y-3">
              {row}
              {row}
              {taxRow && row}
              <div className="flex items-baseline justify-between border-t border-border pt-4">
                <div className={`h-6 w-24 ${bar}`} />
                <div className={`h-7 w-24 ${bar}`} />
              </div>
            </div>
            {coupons && couponBlock}
            <div className={`mt-6 h-12 w-full rounded-[var(--radius)] ${bar}`} />
          </div>
        ) : (
          /* Base draws no card chrome: the rows sit straight on the page. */
          <>
            <div className="space-y-4">
              {row}
              {row}
              {taxRow && row}
              {totalRow}
            </div>
            {coupons && couponBlock}
            {cta}
          </>
        )}
      </div>
    </div>
  );
}

export default CartSkeleton;
