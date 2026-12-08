import { test } from '@playwright/test';

/**
 * Faults that are on main today, one line each. The step still runs in full. It must fail with exactly this message: when it passes,
 * or fails in any other way, the run goes red, so a mark cannot outlive its fault or hide a second one.
 */
export const KNOWN_RED = {
  'late-link': {
    step: 'a confirmation link opened too late says so',
    fault: 'the page calls the password wrong',
    fixedBy: 'branch fix/first-week-of-a-shop (no PR number yet)',
    failure: /a late link is not called a wrong password/,
  },
  'used-link': {
    step: 'a confirmation link opened a second time says so',
    fault: 'the page calls the password wrong',
    fixedBy: 'branch fix/first-week-of-a-shop (no PR number yet)',
    failure: /a used link is not called a wrong password/,
  },
} as const satisfies Record<
  string,
  { step: string; fault: string; fixedBy: string; failure: RegExp }
>;

/** Wrap ONLY the check that shows the fault, never the steps that lead to it. */
export async function redUntilFixed(
  key: keyof typeof KNOWN_RED,
  check: () => Promise<void>
): Promise<void> {
  const known = KNOWN_RED[key];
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
