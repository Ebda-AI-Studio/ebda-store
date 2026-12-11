/**
 * A Latin storefront page paints body copy in a Latin face.
 *
 * `--font-body` used to be `"<look body>", var(--font-arabic), var(--font-sans)` on every page, and most
 * looks set an Arabic-first body face (qamar.atelier: IBM Plex Sans Arabic). Those faces carry Latin
 * glyphs, so an English page rendered - and downloaded four extra font files (~130 KB measured on a real
 * storefront) to paint Latin text in a face the merchant never chose for Latin. `--font-body-latin` is
 * what `globals.css` applies under `html[lang='en']`: the look's own face when it is a Latin one,
 * otherwise the platform Latin family.
 */
import { describe, it, expect } from 'vitest';
import { LOOKS } from '../../packages/shared/src/looks/registry';
import { lookCssVars } from '../../packages/shared/src/types/store-theme';
import { LATIN_BODY_FONTS, latinBodyFace } from '../../packages/shared/src/looks/fonts';
import { buildThemeStyleTag } from '../../apps/web/src/lib/theme-css';

const familyOf = (stack: string | undefined): string | null => {
  const m = stack?.match(/^"([^"]+)"/);
  return m ? m[1] : null;
};

describe('look body face on a Latin page', () => {
  it('never names an Arabic-first family', () => {
    for (const look of LOOKS) {
      const vars = lookCssVars({}, look.id);
      const latin = familyOf(vars['--font-body-latin']);
      if (latin !== null) {
        expect(LATIN_BODY_FONTS.has(latin), `${look.id} paints "${latin}" as Latin body`).toBe(
          true
        );
      }
    }
  });

  it('falls back to the platform Latin family, never to the Arabic stack', () => {
    for (const look of LOOKS) {
      const vars = lookCssVars({}, look.id);
      const value = vars['--font-body-latin'] ?? '';
      expect(value, look.id).not.toMatch(/font-arabic/);
      expect(value, look.id).toMatch(/font-sans/);
    }
  });

  it('keeps the look face on an Arabic page', () => {
    for (const look of LOOKS) {
      const vars = lookCssVars({}, look.id);
      expect(vars['--font-body'], look.id).toContain(`"${look.tokens.fonts.body}"`);
    }
  });

  it('a merchant Latin body font wins on both locales', () => {
    const look = LOOKS.find(l => l.id === 'qamar.atelier');
    expect(look).toBeTruthy();
    const vars = lookCssVars({ bodyFont: 'DM Sans' }, look!.id);
    expect(vars['--font-body']).toContain('"DM Sans"');
    expect(vars['--font-body-latin']).toContain('"DM Sans"');
  });

  it('latinBodyFace only accepts families designed for Latin text', () => {
    expect(latinBodyFace('DM Sans')).toBe('DM Sans');
    expect(latinBodyFace('IBM Plex Sans Arabic')).toBeNull();
    expect(latinBodyFace('Cairo')).toBeNull();
  });
});

describe('the emitted :root carries the Latin body stack', () => {
  it('never sanitizes --font-body-latin into a colour', () => {
    for (const look of LOOKS) {
      const css = buildThemeStyleTag({}, look.id);
      const m = css.match(/--font-body-latin: ([^;]+);/);
      expect(m, `${look.id}: --font-body-latin missing from the emitted :root`).toBeTruthy();
      const value = m![1].trim();
      // sanitizeThemeColor would emit a colour here (hex or "hsl(...)" / "0 0% 0%"), which makes
      // `font-family: var(--font-body-locale)` invalid at computed-value time.
      expect(value, look.id).not.toMatch(/^#/);
      expect(value, look.id).not.toMatch(/^\d+\s+\d+%/);
      expect(value, look.id).toMatch(/font-sans/);
    }
  });

  it('a Latin body face reaches the page as the first family', () => {
    const look = LOOKS.find(l => l.tokens.fonts.body === 'IBM Plex Sans') ?? LOOKS[0];
    const css = buildThemeStyleTag({}, look.id);
    const m = css.match(/--font-body-latin: ([^;]+);/);
    expect(m![1].trim()).toMatch(
      /^(?:"[A-Za-z0-9 '\-]+", var\(--font-sans\)|var\(--font-sans\), system-ui, sans-serif)$/
    );
  });
});
