import { test, type Page } from '@playwright/test';

/**
 * Faults that are on main today, one entry each. The step still runs in full. A failed check is accepted only while the page shows
 * exactly the named fault (`shown`, read once, after the check has waited): when the check passes, or the page shows anything else,
 * the run goes red, so a mark cannot outlive its fault or hide a second one.
 */
type Fault = { fault: string; fixedBy: string; shown: (page: Page) => Promise<boolean> };
const KNOWN_RED = {
  'delivery-price-on-product': {
    fault: 'the product page has no delivery price',
    fixedBy: 'PR #1389',
    shown: async page =>
      (await page.getByRole('main').count()) === 1 &&
      (await page.getByTestId('delivery-price').count()) === 0,
  },
  'delivery-price-in-cart': {
    fault: 'the cart says that delivery is calculated at the checkout',
    fixedBy: 'PR #1389',
    shown: async page =>
      (await page
        .getByRole('main')
        .filter({ hasText: /الشحن\s*(بيتحسب|يحسب) عند الدفع/ })
        .count()) === 1,
  },
} as const satisfies Record<string, Fault>;

/** Wrap ONLY the check that shows the fault, never the steps that lead to it. */
export async function redUntilFixed(
  key: keyof typeof KNOWN_RED,
  page: Page,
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
    throw new Error(`"${known.fault}" is fixed: remove '${key}' from known-red.ts and its wrapper`);
  if (!(await known.shown(page))) throw failure;
  test.info().annotations.push({ type: 'known-red', description: `${key}: ${known.fixedBy}` });
  console.log(`KNOWN RED ${key}: ${known.fault} / ${known.fixedBy}`);
}
