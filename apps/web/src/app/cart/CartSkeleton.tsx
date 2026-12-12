/**
 * The cart page's own box, drawn before the browser's cart is known (CLS fix, storefront speed 3).
 *
 * The server cannot see a shopper's cart: it lives in localStorage. So the first paint used to be the
 * empty state, and the real cart replaced it ~1.2 s later, moving everything below by up to 800 px on a
 * phone (measured 0.0799 CLS on a real store at 390x844; 0.0047 on desktop, where the summary is a
 * column). This draws the cart's final box instead, so the swap changes pixels inside the box and not
 * the page around it.
 *
 * The whole fix is "same shape", so every piece below mirrors what the loaded page actually renders:
 *
 *   heading      CartClient's h1 (text-3xl, 36 px line box) and its count line (mt-2 + text-base, 32 px),
 *                as a SIBLING above the grid, exactly where the real page puts them; the grid itself
 *                carries the mt-8. `tests/unit/cart-placeholder-shape.test.tsx` pins this.
 *   items        the look's CartTable: base is `space-y-10` rows of `flex gap-5` with an 80 px 3:4 image,
 *                Dahab is a `divide-y` list whose rows are `py-6` with a 96/112 px 4:5 image.
 *   continue     the "Continue shopping" link the loaded cart always ends with (mt-8 + min-h-11).
 *   summary      templates/base/OrderSummary (bare rows, dl space-y-4 text-sm, total row border-t pt-5,
 *                children mt-6, CTA mt-8 h-12) or templates/dahab/OrderSummary (its own card p-6 sm:p-7,
 *                text-2xl heading, dl mt-6 space-y-3, total row pt-4, children mt-6, CTA mt-6).
 *
 * Row heights are the real line boxes (text-sm 20 px, text-base 24 px, text-lg 28 px, text-3xl 36 px,
 * text-xs 16 px), not arbitrary bars: a placeholder 4 px short per row moves the page as surely as one
 * that is 50 px too tall.
 *
 * Deliberately static: no pulse, no shimmer. A shopper with a genuinely empty cart sees this for the
 * hydration beat and then the empty state, and a placeholder that draws the eye would make that flash
 * the thing they remember.
 */
export function CartSkeleton({
  dahab = false,
  coupons = false,
  taxRow = false,
  taxNote = false,
}: {
  dahab?: boolean;
  coupons?: boolean;
  /** This shop adds VAT on top: the loaded summary carries that row, so reserve it here too. */
  taxRow?: boolean;
  /** This shop's prices already include VAT: the loaded summary carries the mt-2 text-xs note instead. */
  taxNote?: boolean;
}) {
  const bar = 'rounded bg-muted';
  const row = (kind: string) => (
    <div key={kind} data-skel-row={kind} className="flex items-center justify-between">
      <div className={`h-5 w-20 ${bar}`} />
      <div className={`h-5 w-16 ${bar}`} />
    </div>
  );
  const totalRow = (
    <div
      data-skel-row="total"
      className="flex items-baseline justify-between border-t border-border pt-5"
    >
      <div className={`h-5 w-24 ${bar}`} />
      <div className={`h-7 w-24 ${bar}`} />
    </div>
  );
  const vatNote = taxNote ? (
    <div data-skel-note="vat-included" className="mt-2 h-4 w-40 rounded bg-muted" />
  ) : null;
  const couponBlock = (
    <div className="mt-6">
      <div className={`h-5 w-24 ${bar}`} />
      <div className="mt-2 flex gap-2">
        <div className={`h-11 min-w-0 flex-1 rounded-lg ${bar}`} />
        <div className={`h-11 w-20 rounded-lg ${bar}`} />
      </div>
    </div>
  );
  const continueRow = (
    <div className="mt-8">
      <div className={`h-11 w-40 ${bar}`} />
    </div>
  );

  return (
    <>
      {/* The h1 and the count line, where the real page draws them: above the grid, no bottom margin
          (the grid's own mt-8 is the gap). */}
      <div aria-hidden data-cart-skeleton="">
        <div className={`h-9 w-48 ${bar}`} />
        <div className={`mt-2 h-6 w-28 ${bar}`} />
      </div>

      <div className="mt-8 lg:grid lg:grid-cols-12 lg:gap-8" aria-hidden data-cart-skeleton="">
        <div className="lg:col-span-8">
          {dahab ? (
            /* Dahab: divide-y list, py-6 rows, 96/112 px 4:5 image. */
            <ul className="divide-y divide-border border-y border-border">
              <li className="flex gap-4 py-6 sm:gap-6">
                <div
                  className={`aspect-[4/5] w-24 shrink-0 rounded-[var(--radius)] sm:w-28 ${bar}`}
                />
                <div className="flex min-w-0 flex-1 flex-col gap-3">
                  <div className={`h-5 w-3/4 ${bar}`} />
                  <div className={`h-4 w-24 ${bar}`} />
                  <div className="mt-auto flex items-center justify-between">
                    <div className={`h-11 w-28 rounded-[var(--radius)] ${bar}`} />
                    <div className={`h-5 w-16 ${bar}`} />
                  </div>
                </div>
              </li>
            </ul>
          ) : (
            /* Base: borderless space-y-10 rows, gap-5, 80 px 3:4 image. */
            <div className="space-y-10">
              <div className="flex gap-5">
                <div className={`aspect-[3/4] w-20 flex-shrink-0 ${bar}`} />
                <div className="flex min-w-0 flex-1 flex-col justify-between">
                  <div className={`h-5 w-3/4 ${bar}`} />
                  <div className={`h-4 w-24 ${bar}`} />
                  <div className="flex flex-wrap items-center justify-between gap-x-4">
                    <div className={`h-11 w-28 ${bar}`} />
                    <div className={`h-5 w-16 ${bar}`} />
                  </div>
                </div>
              </div>
            </div>
          )}
          {continueRow}
        </div>

        <div className="mt-8 lg:col-span-4 lg:mt-0">
          {dahab ? (
            /* Dahab wraps the summary in its own card and leads with a text-2xl heading. */
            <div className="rounded-[var(--radius)] border border-border bg-card p-6 sm:p-7">
              <div className={`h-8 w-40 ${bar}`} />
              <div className="mt-6 space-y-3">
                {row('subtotal')}
                {row('shipping')}
                {taxRow && row('vat')}
                <div
                  data-skel-row="total"
                  className="flex items-baseline justify-between border-t border-border pt-4"
                >
                  <div className={`h-6 w-24 ${bar}`} />
                  <div className={`h-7 w-24 ${bar}`} />
                </div>
              </div>
              {vatNote}
              {coupons && couponBlock}
              <div className={`mt-6 h-12 w-full rounded-[var(--radius)] ${bar}`} />
            </div>
          ) : (
            /* Base draws no card chrome: the rows sit straight on the page. */
            <>
              <div className="space-y-4">
                {row('subtotal')}
                {row('shipping')}
                {taxRow && row('vat')}
                {totalRow}
              </div>
              {vatNote}
              {coupons && couponBlock}
              <div className={`mt-8 h-12 w-full rounded-[var(--radius)] ${bar}`} />
            </>
          )}
        </div>
      </div>
    </>
  );
}

export default CartSkeleton;
