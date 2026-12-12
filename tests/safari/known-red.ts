import { test } from '@playwright/test';

/**
 * Faults that are on main today, one entry each, by the rule of tests/first-shop-e2e/known-red.ts: the check runs in full and must fail with
 * exactly this message. When it passes, or fails in any other way, the run goes red, so a mark cannot outlive its fault or hide a second one.
 */
type Fault = { step: string; fault: string; fixedBy: string; failure: RegExp };
export const KNOWN_RED = {
  'install-notice-in-setup': {
    step: 'the shop setup on an iPhone has no install notice over it',
    fault: 'the notice lies over the button to the next step until it is closed',
    fixedBy: 'branch fix/first-shop-small',
    failure: /the install notice in the shop setup/,
  },
  'english-account-mail': {
    step: 'the links in the account mails of an Arabic shopper lead to the Arabic page',
    fault: 'the sign-up form does not send the language, so the mails and their links are English',
    fixedBy: 'branch fix/shopper-mail-language',
    failure: /the mailed link keeps the Arabic page/,
  },
} as const satisfies Record<string, Fault>;

/** Wrap ONLY the check that shows the fault, never the steps that lead to it. */
export async function redUntilFixed(
  key: keyof typeof KNOWN_RED,
  check: () => Promise<void>
): Promise<void> {
  const known: Fault = KNOWN_RED[key];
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
