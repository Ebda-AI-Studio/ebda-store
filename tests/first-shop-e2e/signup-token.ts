import type { Page, Request, Response } from '@playwright/test';

/** The server's minimum fill time (SIGNUP_MIN_FILL_MS, default 3000 ms) counts from the form token it issued; the limit stays on here. */
export const MIN_FILL_MS = 3_200;

/**
 * True once the page has HELD a form token for the minimum fill time. `stamp` 0 means no token has arrived: that is never old
 * enough (row 3676: `now - 0` passed at once, the click went out with no token and the server answered SIGNUP_FORM_INVALID).
 */
export const heldLongEnough = (stamp: number, now: number): boolean =>
  stamp > 0 && now - stamp > MIN_FILL_MS;

/** When the page's latest form token arrived (0 = none yet). A new document starts again from 0: its form holds no token. */
export function trackSignupToken(page: Page): () => number {
  let last = 0;
  page.on('request', (r: Request) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) last = 0;
  });
  page.on('response', (r: Response) => {
    if (r.url().includes('/auth/merchant/signup-token') && r.ok()) last = Date.now();
  });
  return () => last;
}
