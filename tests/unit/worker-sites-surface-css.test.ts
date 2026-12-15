/**
 * Accounts and status are Workers that build their pages in code: they take the foundation's ONE surface CSS string (SURFACE-CSS-1, v0.4.16)
 * and serve the Plex files themselves from a Workers assets directory (registers 687 + 688). Fails on v0.4.15: no `surfaceCss` there.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { surfaceCss } from '../../packages/shared/src/foundation/tokens';
import { arabicSpacingIssues } from '../../packages/shared/src/foundation/design-guards';
import { SIGN_IN_CSS, SIGN_IN_PAGE_CSP } from '../../apps/accounts/src/sign-in-page';

const ROOT = join(__dirname, '../..');
const KIT_FONTS = join(ROOT, 'packages/site-kit/fonts');
const woff2 = (dir: string) =>
  readdirSync(dir)
    .filter(f => f.endsWith('.woff2'))
    .sort();

describe.each(['accounts', 'status'])('%s serves its own Plex files', app => {
  const dir = join(ROOT, 'apps', app, 'public/fonts');
  it('the six files equal the site-kit copy byte for byte', () => {
    expect(woff2(dir)).toEqual(woff2(KIT_FONTS));
    expect(woff2(dir)).toHaveLength(6);
    for (const f of woff2(dir)) {
      expect(readFileSync(join(dir, f)).equals(readFileSync(join(KIT_FONTS, f))), f).toBe(true);
    }
  });
  it('wrangler serves ./public as assets', () => {
    expect(readFileSync(join(ROOT, 'apps', app, 'wrangler.jsonc'), 'utf8')).toMatch(
      /"assets":\s*\{\s*"directory":\s*"\.\/public"\s*\}/
    );
  });
});

describe('page CSS and CSP', () => {
  it('the sign-in CSS carries surfaceCss (Plex @font-face, Arabic reset) and its CSP allows own fonts only', () => {
    expect(SIGN_IN_CSS.startsWith(surfaceCss('/fonts'))).toBe(true);
    expect(arabicSpacingIssues(SIGN_IN_CSS)).toEqual([]);
    expect(SIGN_IN_PAGE_CSP).toContain("font-src 'self'");
  });
  it('the status page CSS carries surfaceCss and its CSP allows own fonts only', () => {
    const render = readFileSync(join(ROOT, 'apps/status/src/render.ts'), 'utf8');
    const index = readFileSync(join(ROOT, 'apps/status/src/index.ts'), 'utf8');
    expect(render).toContain("surfaceCss('/fonts')");
    expect(render).not.toMatch(/#faf8f3/i);
    expect(index).toContain("font-src 'self'");
  });
});
