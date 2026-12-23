import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIN_FILL_MS, heldLongEnough, trackSignupToken } from '../first-shop-e2e/signup-token';

// Register row 3676. The first-shop journey must behave like a person: it may submit only after the sign-up page has held its
// form token for the server's minimum fill time. It runs in the merge queue only, so the waiting rule is pinned here.
function fakePage() {
  const on: Record<string, (x: unknown) => void> = {};
  const main = {};
  const page = {
    on: (event: string, fn: (x: unknown) => void) => {
      on[event] = fn;
    },
    mainFrame: () => main,
  };
  return {
    stamp: trackSignupToken(page as never),
    token: (ok = true) =>
      on.response({
        url: () => 'https://api.ebda.app/api/v1/auth/merchant/signup-token',
        ok: () => ok,
      }),
    navigate: () => on.request({ isNavigationRequest: () => true, frame: () => main }),
    subrequest: () => on.request({ isNavigationRequest: () => false, frame: () => main }),
  };
}

describe('first-shop journey: the wait before a sign-up is sent', () => {
  afterEach(() => vi.useRealTimers());

  it('no token yet is never old enough', () => {
    expect(heldLongEnough(0, Date.now())).toBe(false);
    expect(heldLongEnough(1_000, 1_000 + MIN_FILL_MS)).toBe(false);
    expect(heldLongEnough(1_000, 1_001 + MIN_FILL_MS)).toBe(true);
  });

  it('the wait is longer than the minimum the product enforces by default', async () => {
    vi.stubEnv('SIGNUP_MIN_FILL_MS', '');
    const { abuseConfig } = await import('../../apps/api/src/lib/abuse-config');
    expect(MIN_FILL_MS).toBeGreaterThan(abuseConfig.signupMinFillMs());
    vi.unstubAllEnvs();
  });

  it('stamps a good token answer, and starts again from 0 on a new document', () => {
    vi.useFakeTimers({ now: 5_000 });
    const p = fakePage();
    p.token(false);
    expect(p.stamp()).toBe(0);
    p.token();
    expect(p.stamp()).toBe(5_000);
    p.subrequest();
    expect(p.stamp()).toBe(5_000);
    p.navigate();
    expect(p.stamp()).toBe(0);
  });
});
