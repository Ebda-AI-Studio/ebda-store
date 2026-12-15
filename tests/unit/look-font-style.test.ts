import { describe, it, expect } from 'vitest';
import {
  THEME_SETTINGS_SCHEMA,
  getLook,
  lookCssVars,
  lookFontsHref,
  resolveLookFonts,
} from '@ebda/shared';

/**
 * G3 point 3: "Font style" (the second choice after serif) was saved to the draft, but nothing on a look
 * store read it (the `--font-family` var it set is used by no rule), so the headings stayed in the look's
 * own face. The styles come from the editor's own select, in its order: serif, a sans, rounded.
 */
const look = getLook('qamar.atelier')!;
const styles = THEME_SETTINGS_SCHEMA.flatMap(g => g.settings)
  .find(s => s.id === 'fontFamily')!
  .options!.map(o => String(o.value))
  .filter(v => v !== 'default');
const [SERIF, SANS, ROUNDED] = styles;
const FACES = ['Playfair Display', 'Manrope', 'Nunito'];

describe('Font style on a look store', () => {
  it('every non-default style sets the heading face', () => {
    expect(styles).toHaveLength(3);
    expect(
      [SERIF, SANS, ROUNDED].map(f => resolveLookFonts(look, { fontFamily: f }).display)
    ).toEqual(FACES);
  });
  it('the painted var and the loaded fonts follow it', () => {
    expect(lookCssVars({ fontFamily: SANS }, look.id)['--font-display']).toContain('"Manrope"');
    expect(lookFontsHref(look, { fontFamily: SANS })).toContain('family=Manrope');
  });
  it('no choice keeps the look: default, nothing, or an unknown value', () => {
    for (const fontFamily of ['default', undefined, 'comic'])
      expect(resolveLookFonts(look, { fontFamily }).display).toBe(look.tokens.fonts.display);
  });
  it('a heading font of their own still wins over the style, and the body is never touched', () => {
    expect(resolveLookFonts(look, { fontFamily: SANS, headingFont: 'Cairo' }).display).toBe(
      'Cairo'
    );
    expect(resolveLookFonts(look, { fontFamily: SANS }).body).toBe(look.tokens.fonts.body);
  });
});
