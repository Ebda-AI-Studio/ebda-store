import type { LookDefinition } from './types';

/** Weights per family actually used by the looks. '' = the family ships one weight only. */
export const LOOK_FONT_SPECS: Record<string, string> = {
  'Noto Naskh Arabic': 'wght@400;700',
  'IBM Plex Sans Arabic': 'wght@400;500;600;700',
  'Cormorant Garamond': 'wght@600',
  Lalezar: '',
  Tajawal: 'wght@400;500;700',
  // LB-03 (W2a): Archivo is only Lookbook's Latin DISPLAY; one heavy weight matches Lalezar's poster
  // voice (every heading weight resolves to 800 under CSS font matching).
  Archivo: 'wght@800',
  // Drop's Latin DISPLAY: a heavy condensed face, one weight (every heading weight resolves to it).
  Anton: '',
  'Aref Ruqaa': 'wght@400;700',
  'Noto Sans Arabic': 'wght@400;500;600;700',
  'Playfair Display': 'wght@600',
  'IBM Plex Sans': 'wght@500;600',
  Changa: 'wght@600;700',
  Cairo: 'wght@400;600;700',
  Manrope: 'wght@600;700',
  Alexandria: 'wght@500;700',
  'Readex Pro': 'wght@400;500;600',
  'Inter Tight': 'wght@500;600',
  Amiri: 'wght@400;700',
  Fraunces: 'wght@600',
  Rubik: 'wght@500;700',
  'DM Sans': 'wght@500;700',
  Figtree: 'wght@500;600',
  'El Messiri': 'wght@600;700',
  Lora: 'wght@500;600',
  'Baloo Bhaijaan 2': 'wght@600;700',
  Almarai: 'wght@400;700;800',
  Nunito: 'wght@600;700;800',
  'Reem Kufi': 'wght@600',
  'Bodoni Moda': 'wght@600',
  'Markazi Text': 'wght@600',
  'Libre Caslon Text': 'wght@400;700',
  Kufam: 'wght@600',
  Italiana: '',
};

/** The heading face each non-default "Font style" stands for; all are in `LOOK_FONT_SPECS`. */
const FONT_STYLE_DISPLAY: Record<string, string> = {
  serif: 'Playfair Display',
  modern: 'Manrope',
  rounded: 'Nunito',
};

/**
 * The families designed for Latin text, so a Latin page may paint body copy in them.
 *
 * Everything else in `LOOK_FONT_SPECS` is an Arabic-first face (IBM Plex Sans Arabic, Cairo, Tajawal,
 * Noto Sans Arabic, ...) or a display-only Latin serif. An Arabic-first face carries Latin glyphs, which
 * is why it "worked" on English pages: it painted the Latin text itself, and the browser downloaded its
 * Latin subsets to do it. On a storefront that is 4 extra font files (~130 KB) and a Latin page that
 * reads in a face the merchant never chose for Latin.
 */
const LATIN_BODY_FONTS = new Set([
  'Archivo',
  'IBM Plex Sans',
  'Manrope',
  'Inter Tight',
  'Rubik',
  'DM Sans',
  'Figtree',
  'Lora',
  'Nunito',
  'Libre Caslon Text',
  // Latin display faces: a merchant may set one as their body face, and then it stays theirs on an
  // English page too. Leaving them out silently swapped a merchant's own choice for the platform face.
  'Cormorant Garamond',
  'Playfair Display',
  'Fraunces',
  'Bodoni Moda',
  'Italiana',
  'Lalezar',
]);

/**
 * The face a Latin page paints body copy in: the look's own when it is a Latin body face, otherwise the
 * platform Latin family (`--font-sans`, Plus Jakarta Sans) rather than the look's Arabic-first face.
 */
export function latinBodyFace(body: string): string | null {
  return LATIN_BODY_FONTS.has(body) ? body : null;
}

/** True for a family the looks system can load (it has an entry in `LOOK_FONT_SPECS`). */
export function isLookFont(family: unknown): family is string {
  return (
    typeof family === 'string' && Object.prototype.hasOwnProperty.call(LOOK_FONT_SPECS, family)
  );
}

/**
 * The faces a look store actually paints, merchant first (Ruling LOOKS-3): a stored
 * `headingFont` / `bodyFont` wins over the look's, but ONLY when it is a family in
 * `LOOK_FONT_SPECS` — anything else (a legacy store's old font kept through a "keep" switch,
 * a typo) is ignored here so the CSS never names a family nothing loads. `latin` follows a
 * merchant heading override (an English heading in the merchant's face, not the look's Latin
 * face); without one it is the look's Latin display family (Ruling LOOKS-7).
 */
export function resolveLookFonts(
  look: LookDefinition,
  theme: { headingFont?: unknown; bodyFont?: unknown; fontFamily?: unknown } = {}
): { display: string; body: string; latin: string } {
  const { fonts } = look.tokens;
  // The editor's "Font style" (serif / modern / rounded) is a merchant choice too: with no heading
  // font of their own it sets the heading face. 'default' (or nothing) is no choice: the look's own.
  const styled =
    typeof theme.fontFamily === 'string' &&
    Object.prototype.hasOwnProperty.call(FONT_STYLE_DISPLAY, theme.fontFamily)
      ? FONT_STYLE_DISPLAY[theme.fontFamily]
      : undefined;
  const display = isLookFont(theme.headingFont) ? theme.headingFont : (styled ?? fonts.display);
  const body = isLookFont(theme.bodyFont) ? theme.bodyFont : fonts.body;
  const latin = display === fonts.display ? fonts.latin : display;
  return { display, body, latin };
}

/**
 * One Google Fonts css2 URL carrying exactly the families this look store paints
 * (`resolveLookFonts`): the look's own, or a merchant override that replaced one.
 */
export function lookFontsHref(
  look: LookDefinition,
  theme: { headingFont?: unknown; bodyFont?: unknown; fontFamily?: unknown } = {}
): string {
  const fams = [...new Set(Object.values(resolveLookFonts(look, theme)))];
  const q = fams.map(f => {
    const spec = LOOK_FONT_SPECS[f];
    if (spec === undefined) throw new Error(`no font spec for ${f}`);
    return 'family=' + encodeURIComponent(f).replace(/%20/g, '+') + (spec ? ':' + spec : '');
  });
  return `https://fonts.googleapis.com/css2?${q.join('&')}&display=swap`;
}
