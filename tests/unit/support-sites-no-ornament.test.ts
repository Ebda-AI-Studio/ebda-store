import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { BRAND, SITE_FOOTER_CSS, SITE_NAV_CSS } from '../../packages/shared/src/brand';
import * as brandModule from '../../packages/shared/src/brand';
import {
  ORNAMENT_RE,
  arabicSpacingIssues,
  cssIssues,
  fontFamilyIssues,
  orangeIssues,
  ornamentIssues,
} from '../../packages/shared/src/foundation/design-guards';

/**
 * Ruling CONTENT-ONE-SOURCE-1 / BRAND-TECH-1 / canon M16 + D12-002 (Ahmad 2026-12-01: "the design for them also still holds the old islamic design"):
 * help, docs, status and ebdaaistudio.com carry NO Arabic-Islamic ornament and follow the foundation design language (night + gold, no orange,
 * one type family, no AI-tell backgrounds). The marketing site already had this guard (`marketing-no-hexagram.test.ts`); this is the same rule for
 * the four other surfaces. The foundation guards (`ornamentIssues`, `cssIssues`, `fontFamilyIssues`, `orangeIssues`, `arabicSpacingIssues`) read the
 * CSS each surface really ships.
 *
 * Removed with this guard: brand module `SITE_ART_SVGS`, `SITE_ART_CSS`, `siteMedalHtml` and the star/strip/tessellation generators
 * (`artStar`, `artPoly`, `medallion` m8/m12/mq/mo, `strip`, `tess`); the `.medal*`, `.tess` and `.site-header::after` / `.sf::before` gold-strip
 * rules; the `tess` page option of the shared shell; the medallion dividers on the help and docs landing pages and the status page.
 */
const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');
/** CSS inside a TS template: `${BRAND.fonts.stacks.sans}` and `${BRAND.colors.gold}` are replaced by their values, so the guards judge what ships. */
const resolveBrand = (t: string) =>
  t
    .replace(
      /\$\{BRAND\.fonts\.stacks\.(sans|mono|arabic)\}/g,
      (_m, k: 'sans' | 'mono' | 'arabic') => BRAND.fonts.stacks[k]
    )
    .replace(
      /\$\{BRAND\.colors\.(night|gold|lift)\}/g,
      (_m, k: 'night' | 'gold' | 'lift') => BRAND.colors[k]
    );
const SURFACES = [
  'apps/help',
  'apps/docs',
  'apps/status',
  'apps/company',
  'packages/site-kit',
] as const;

const walk = (d: string): string[] =>
  existsSync(d)
    ? readdirSync(d).flatMap(f => {
        const p = path.join(d, f);
        if (/node_modules|[\\/](out|dist|\.next|\.wrangler)$/.test(p)) return [];
        return statSync(p).isDirectory() ? walk(p) : [p];
      })
    : [];
/** Source files of a surface that ship or build to public output (content is prose, scanned too). */
const sources = (app: string) =>
  walk(path.join(ROOT, app)).filter(
    f => /\.(tsx?|mjs|js|css|svg|mdx?|html)$/.test(f) && !/\.test\./.test(f)
  );
/** wa-source is Chat's own help copy (vendored verbatim); the ornament words never appear in it, and it is scanned too. */

/** Removed identifiers: any return is a regression, whatever the file. */
const REMOVED =
  /SITE_ART_(?:SVGS|CSS)|siteMedalHtml|class="medal|\.medal\b|\.tess\b|class="[^"]*\btess\b|motifs\/|\btess\d*\b|\bartStar\b|\bartPoly\b|ART_(?:GOLD|BRASS|SILVER)/;

describe('help, docs, status and the company site carry no Arabic-Islamic ornament', () => {
  it('the art generators are gone from the brand module', () => {
    for (const k of ['SITE_ART_SVGS', 'SITE_ART_CSS', 'siteMedalHtml'])
      expect(k in brandModule, k).toBe(false);
    expect(read('packages/shared/src/brand/index.ts')).not.toMatch(REMOVED);
  });

  it.each(SURFACES)(
    '%s: no ornament file name, asset reference, class or removed identifier',
    app => {
      const files = sources(app);
      expect(files.length, `${app} has files to scan`).toBeGreaterThan(0);
      const texts = Object.fromEntries(
        files.map(f => [path.relative(ROOT, f), readFileSync(f, 'utf8')])
      );
      expect(ornamentIssues(texts)).toEqual([]);
      for (const [f, t] of Object.entries(texts)) expect(t, f).not.toMatch(REMOVED);
    }
  );

  it('the shared site CSS (help + docs + status) and the company stylesheet have no ornament, AI-tell background, orange or second font family', () => {
    const css: Record<string, string> = {
      'site-kit site.css': read('packages/site-kit/src/css/site.css'),
      SITE_NAV_CSS: SITE_NAV_CSS,
      SITE_FOOTER_CSS: SITE_FOOTER_CSS,
      'company site.css': read('apps/company/src/site.css'),
      'status render.ts (inline CSS)': resolveBrand(read('apps/status/src/render.ts')),
    };
    for (const [name, text] of Object.entries(css)) {
      expect(ornamentIssues({ [name]: text }), `${name} ornament`).toEqual([]);
      expect(cssIssues(text), `${name} background effects`).toEqual([]);
      expect(orangeIssues(text), `${name} orange`).toEqual([]);
      expect(fontFamilyIssues(text), `${name} font family`).toEqual([]);
      expect(arabicSpacingIssues(text), `${name} Arabic letter-spacing`).toEqual([]);
      // no repeating SVG data-URI strip or watermark (the old gold strip under the header and on the footer band)
      expect(text, `${name} data-URI SVG background`).not.toMatch(
        /url\(["']?data:image\/svg\+xml[^)]*\)\s*(?:center|[\d.]+px)[^;]*repeat/
      );
    }
  });

  it('the guard detects what it claims to (negative controls)', () => {
    expect(ORNAMENT_RE.test('arabesque-border.svg')).toBe(true);
    expect(REMOVED.test("bg-[url('/motifs/tess8.svg')]")).toBe(true);
    expect(
      ornamentIssues({ 'x.css': '.medal{height:44px}\n.tess{background:none}' }).length
    ).toBeGreaterThan(0);
    expect(REMOVED.test('<div class="medal m8"></div>')).toBe(true);
    expect(REMOVED.test('<main class="wrap tess">')).toBe(true);
    expect(REMOVED.test('import { siteMedalHtml } from "x"')).toBe(true);
    expect(REMOVED.test('<main class="wrap">')).toBe(false);
    expect(orangeIssues('a{color:#ff7a00}').length).toBeGreaterThan(0);
    expect(fontFamilyIssues('a{font-family:"Amiri",serif}').length).toBeGreaterThan(0);
  });
});
