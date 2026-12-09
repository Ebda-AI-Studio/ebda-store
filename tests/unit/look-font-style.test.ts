import { describe, it, expect } from 'vitest';
import { getLook, lookCssVars, lookFontsHref, resolveLookFonts } from '@ebda/shared';

/**
 * G3 point 3: "Font style: Modern" was saved to the draft, but nothing on a look store read it (the
 * `--font-family` var it set is used by no rule), so the headings stayed in the look's serif.
 */
const look = getLook('qamar.atelier')!;

describe('Font style on a look store', () => {
  it('modern / serif / rounded set the heading face', () => {
    expect(resolveLookFonts(look, { fontFamily: 'modern' }).display).toBe('Manrope');
    expect(resolveLookFonts(look, { fontFamily: 'serif' }).display).toBe('Playfair Display');
    expect(resolveLookFonts(look, { fontFamily: 'rounded' }).display).toBe('Nunito');
  });
  it('the painted var and the loaded fonts follow it', () => {
    expect(lookCssVars({ fontFamily: 'modern' }, look.id)['--font-display']).toContain('"Manrope"');
    expect(lookFontsHref(look, { fontFamily: 'modern' })).toContain('family=Manrope');
  });
  it('no choice keeps the look: default, nothing, or an unknown value', () => {
    for (const fontFamily of ['default', undefined, 'comic'])
      expect(resolveLookFonts(look, { fontFamily }).display).toBe(look.tokens.fonts.display);
  });
  it('a heading font of their own still wins over the style, and the body is never touched', () => {
    expect(resolveLookFonts(look, { fontFamily: 'modern', headingFont: 'Cairo' }).display).toBe(
      'Cairo'
    );
    expect(resolveLookFonts(look, { fontFamily: 'modern' }).body).toBe(look.tokens.fonts.body);
  });
});
