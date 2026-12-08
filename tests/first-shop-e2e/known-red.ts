import { test } from '@playwright/test';

/**
 * Faults that are on main today, one line each. The step still runs in full. It must fail with exactly this message: when it passes,
 * or fails in any other way, the run goes red, so a mark cannot outlive its fault or hide a second one.
 */
type Fault = { step: string; fault: string; fixedBy: string; failure: RegExp };
const KNOWN_RED = {
  'delivery-price-before-checkout': {
    step: 'the product page, the cart, the checkout and the order show the same delivery price',
    fault: 'the product page and the cart do not show the delivery price',
    fixedBy: 'branch feat/shop-for-customers',
    failure: /the (product page|cart) shows the delivery price/,
  },
} as const satisfies Record<string, Fault>;

/** Wrap ONLY the check that shows the fault, never the steps that lead to it. */
export async function redUntilFixed(
  key: keyof typeof KNOWN_RED,
  check: () => Promise<void>
): Promise<void> {
  const known: Fault = KNOWN_RED[key]; // named type: the list may be empty
  let failure: unknown;
  try {
    await check();
  } catch (err) {
    failure = err;
  }
  if (failure === undefined)
    throw new Error(
      `"${known.step}" passes now: remove '${key}' from known-red.ts and its wrapper`
    );
  if (!known.failure.test(String(failure))) throw failure;
  test.info().annotations.push({ type: 'known-red', description: `${key}: ${known.fixedBy}` });
  console.log(`KNOWN RED ${key}: ${known.step} / ${known.fault} / ${known.fixedBy}`);
}
