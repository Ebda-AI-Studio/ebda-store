/**
 * The docked cookie bar (`#ebda-consent`) publishes its height as `--ebda-consent-h` (packages/shared/src/tracking/browser.ts).
 * The auth shell is as tall as the viewport minus that height and scrolls its form column inside, so the bar never overlays a form
 * action at rest or while scrolling. The behaviour is covered in a real browser by tests/builder-e2e/auth-cookie-bar.e2e.ts (Builder E2E
 * job); this is the fast guard on the pieces that make it work.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('auth shell gives the cookie bar real space', () => {
  it('the tracker still publishes --ebda-consent-h (the name the shell reads)', () => {
    expect(read('../../../../../packages/shared/src/tracking/browser.ts')).toContain(
      "'--ebda-consent-h'"
    );
  });
  it('the shell height is the viewport minus the bar, and the form column scrolls inside it', () => {
    const shell = read('./AuthShell.tsx');
    expect(shell).toContain('h-[calc(100dvh-var(--ebda-consent-h,0px))]');
    expect(shell).toMatch(/data-testid="auth-form-column"\s+className="[^"]*overflow-y-auto/);
  });
  it('the setup and gate pages (onboarding, verify-email, accept-invite) end above the bar and scroll inside', () => {
    const shell = read('../onboarding/PublicShell.tsx');
    expect(shell).toMatch(
      /data-testid="public-shell"\s+className="h-\[calc\(100dvh-var\(--ebda-consent-h,0px\)\)\] overflow-y-auto/
    );
    expect(shell).toContain('min-h-[calc(100dvh-2.5rem-var(--ebda-consent-h,0px))]');
    // the onboarding steps open at the top of that scroller, not only of the window
    expect(read('../../app/onboarding/_components/OnboardingFlow.tsx')).toContain(
      "getElementById('admin-main-content')"
    );
  });
});
