/**
 * Help and docs (the site-kit shell) take their colours, font block and Arabic reset from the foundation's ONE surface CSS string
 * (SURFACE-CSS-1, foundation v0.4.16; registers 687 + 688) instead of a hand-copied palette. Fails on v0.4.15: no `surfaceCss` there.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FONT_FILES, surfaceCss } from '@ebda/shared/design';
import {
  arabicSpacingIssues,
  fontFamilyIssues,
  tokenCopyIssues,
} from '../../packages/shared/src/foundation/design-guards';
// @ts-expect-error plain ESM without types
import { renderPage, writeSiteCss } from '../../packages/site-kit/src/build/shell.mjs';

const out = mkdtempSync(join(tmpdir(), 'site-kit-surface-css-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));
const siteCssSource = readFileSync(
  join(__dirname, '../../packages/site-kit/src/css/site.css'),
  'utf8'
);

describe('help + docs surface CSS', () => {
  it('the page head carries the foundation string: Plex @font-face, night/cream roles, Arabic reset', () => {
    const html = renderPage({
      lang: 'ar',
      title: 'x | y',
      description: 'd',
      canonical: 'https://help.ebda.app/ar/',
      siteLabel: 'مركز المساعدة',
      homeHref: '/ar/',
      main: '<p>x</p>',
      skipLabel: 'skip',
      footer: '',
      search: { action: '/search/', label: 's', placeholder: 's', button: 's' },
    } as never) as string;
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
    expect(style).toContain(surfaceCss('/assets/fonts'));
    expect(style.match(/@font-face/g)).toHaveLength(6);
    expect(arabicSpacingIssues(style)).toEqual([]);
    expect(fontFamilyIssues(style)).toEqual([]);
    expect(html).not.toContain('fonts.googleapis.com'); // self-hosted: nothing from Google
  });

  it('serves the six Plex files the @font-face block names, same origin', () => {
    writeSiteCss(out);
    for (const f of FONT_FILES) {
      for (const w of [400, 500, 600]) {
        expect(
          existsSync(join(out, 'assets/fonts', `${f.file}-${w}-normal.woff2`)),
          `${f.file}-${w}`
        ).toBe(true);
      }
    }
  });

  it('the shared stylesheet no longer copies a foundation colour by hand', () => {
    expect(tokenCopyIssues(siteCssSource)).toEqual([]);
  });
});
