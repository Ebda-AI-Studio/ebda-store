/**
 * The docked cookie bar (`#ebda-consent`) publishes its height as `--ebda-consent-h` (packages/shared/src/tracking/browser.ts).
 * The auth shell must end its column above it and scroll-into-view must stop above it. The behaviour is covered end to end by
 * tests/smoke/admin-auth-cookie-bar.smoke.spec.ts (post-deploy); this is the fast guard on the two pieces that make it work.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('auth shell reserves the cookie bar height', () => {
  it('the tracker still publishes --ebda-consent-h (the name the shell reads)', () => {
    expect(read('../../../../../packages/shared/src/tracking/browser.ts')).toContain(
      "'--ebda-consent-h'"
    );
  });
  it('AuthShell ends its form column with a spacer as tall as the bar', () => {
    const shell = read('./AuthShell.tsx');
    expect(shell).toMatch(/data-testid="auth-consent-spacer"/);
    expect(shell).toContain('h-[var(--ebda-consent-h,0px)]');
  });
  it('html scroll-padding-bottom follows the bar so focus and scroll-into-view clear it', () => {
    expect(read('../../styles/globals.css')).toMatch(
      /scroll-padding-bottom:\s*var\(--ebda-consent-h,\s*0px\)/
    );
  });
});
