import { deriveBrandRoles } from '@ebda/shared';

export interface StoreTheme {
  // Core brand colors (HSL triplets e.g. '36 36% 52%')
  primaryColor: string;
  primaryForeground: string;
  secondaryColor: string;
  secondaryForeground: string;
  accentColor: string;
  accentForeground: string;
  backgroundColor: string;
  foregroundColor: string;
  cardColor: string;
  cardForeground: string;
  mutedColor: string;
  mutedForeground: string;
  borderColor: string;
  /** Form-field boundary (`--input`). The palette keeps it on `borderColor` (Ruling B1-43). */
  inputColor?: string;
  fontFamily: string;
  borderRadius: string;
  /**
   * Homepage section background preset — added 2026-05-17 (Sprint 1).
   * When unset or 'none', sections share the page background and rely
   * on padding + section title anchors for rhythm. When set to a named
   * preset, adjacent sections alternate visibly via `--bg-page` ↔
   * `--bg-section-alt` CSS tokens resolved in @ebda/shared.
   *
   * - `none`         — flat surface, no alternation
   * - `warmSand`     — #FAF7F2 ↔ #F0EAE0 (premium grocery / heritage)
   * - `coolGrey`     — #F8F8F8 ↔ #EEEEEE (tech / modern)
   * - `pureWhite`    — #FFFFFF ↔ #FAFAFA (minimal rhythm without color)
   * - `brandColor`   — derived from `primaryColor` (HSL lifted to 96%/92% L)
   */
  backgroundPreset?: 'none' | 'warmSand' | 'coolGrey' | 'pureWhite' | 'brandColor';
  /**
   * Opt-in brand pill (C5 from 2026-05-17 UI refresh). When true, the
   * store name renders as a small pill in the top-START corner of every
   * product card image. Hidden automatically when an OOS ribbon or NEW
   * badge is in that corner. Default false.
   */
  showBrandBadge?: boolean;
  /** Opt-in "New" badge on product cards (Ruling D1016-NEW-1). Default false. */
  showNewBadge?: boolean;
  /**
   * Opt-in quick-add (+) circle overlay on carousel cards (E3).
   * Single-tap add-to-cart without leaving the page. Default false.
   */
  showQuickAdd?: boolean;
  /** Show the "Our Story" homepage block. Default true (uses heroImage + description). */
  showBrandStory?: boolean;
  /** Show the 3-up trust strip above the footer. Default true. */
  showTrustStrip?: boolean;
  /** Trust-strip layout direction. Default 'horizontal' (3-up grid). */
  trustStripLayout?: 'horizontal' | 'vertical';
  /** Trust-strip size — scales icons + labels together. Default 'md'. */
  trustStripSize?: 'sm' | 'md' | 'lg';
  /** Header logo sizing (per-store). 'auto' fits each logo by its measured
   *  aspect ratio; sm/md/lg nudge the box. Default 'auto'. Mirrors the
   *  @ebda/shared StoreTheme field consumed by the storefront StoreLogo. */
  logoSize?: 'auto' | 'sm' | 'md' | 'lg';
  /** Show the virtual Best Sellers tile in the homepage category strip
   *  (default true). Toggled on the Categories page beside the cover. */
  showBestSellersTile?: boolean;
  /** Footer-specific logo URL — overrides branding.logo on the storefront
   *  footer when set. Ahmad 2026-05-20: for dark footers needing a white logo. */
  footerLogo?: string;
  /** Apply CSS `filter: brightness(0) invert(1)` to the main logo in the
   *  footer (renders it white). Ignored when footerLogo is set. */
  footerLogoInvert?: boolean;
  /** Hide the mobile-only footer logo when true. Desktop footer logo
   *  unaffected. Ahmad 2026-05-21. */
  hideFooterLogoMobile?: boolean;
  /**
   * Explicit page background HSL triplet. When both bgPage and bgSectionAlt
   * are set, resolveBackgroundPreset uses them directly (Branding v2, 2026-06-17).
   */
  bgPage?: string;
  /** Paired with bgPage — alternate-section background HSL triplet. */
  bgSectionAlt?: string;
  /**
   * When true, footer social icons render in each platform's official brand
   * color instead of inheriting currentColor. Default false. 2026-06-24.
   */
  footerSocialOriginalColor?: boolean;
  /**
   * When true, the storefront web-push prompt + OneSignal SDK are active.
   * Default false — no push UI even when the push_notifications plan feature
   * is on. Toggled via Branding → Theme. 2026-06-27.
   */
  storefrontWebPushEnabled?: boolean;
  /**
   * 2026-07-12 persona-completion chrome pass (elegant hairline title +
   * whisper see-all, classic circular category tiles, bold bordered
   * header + inverted footer). Default false — existing stores unaffected;
   * seeded true on new stores at creation. Toggled via Branding → Theme.
   */
  personaChromeV2?: boolean;
  /**
   * Suppresses the doubled card-frame look on ProductCarousel + CategoryStrip
   * when showCardFrame is on. Default false — existing stores unaffected;
   * seeded true on new stores at creation. Toggled via Branding → Theme.
   */
  frameChromeDedup?: boolean;
  /**
   * When true, elegant's empty-state CTA arrow flips direction for RTL
   * (`←` in Arabic, `→` in English) instead of always rendering `→`.
   * Default false — existing stores unaffected; seeded true on new stores
   * at creation. Toggled via Branding → Theme. 2026-07-12.
   * @deprecated Ruling EP-8: no renderer reads it; the Theme tab has no control and new stores are not seeded.
   */
  rtlPolish?: boolean;
  /**
   * Merchant-controlled display order for footer social icons.
   * Array of platform keys (e.g. ['tiktok','instagram','whatsapp']).
   * Edited in Branding → Social Links. 2026-06-27.
   */
  socialOrder?: string[];
  /**
   * When true, the Floating Widget ignores per-button color overrides and
   * uses each kind's registered brand color. Default false. 2026-06-24.
   */
  floatingWidgetOriginalColor?: boolean;
  /**
   * Restore the uppercase chrome styling — nav/footer/headings/labels.
   * Default false = natural case. When true, site-chrome elements render
   * uppercase via [data-ui-uppercase='true'] .ui-caps-toggle in globals.css.
   */
  uppercaseStyle?: boolean;
  /** RETIRED (Ruling DIGITS-1): Western digits everywhere; ignored. Kept so stored themes still parse. */
  arabicNumerals?: boolean;
  /**
   * Show a "Branches"/"فروعنا" column in the storefront footer listing
   * published Locations. Default false — a store with Locations enabled for
   * the /locations page is unaffected until it opts in here. Also requires
   * `locationsEnabled` and ≥1 published location. Toggled via Branding →
   * Locations. Mirrors the @ebda/shared StoreTheme field. 2026-09-25 (B3).
   */
  showBranchesInFooter?: boolean;
  /** Free-tier wa.me toggles (SP8); unset = ON when the store has a number. */
  waMeProductShare?: boolean;
  waMeOrderQuestion?: boolean;
  waMeCodConfirm?: boolean;
}

/**
 * How a tab writes the form. A picture upload finishes seconds after it started, so it must hand
 * over an update function (`prev => ({ ...prev, logo })`) and never a copy taken when it began.
 */
export type BrandingSetter = (
  next: StoreBranding | ((prev: StoreBranding) => StoreBranding)
) => void;

export interface StoreBranding {
  id: string;
  /** The storefront skin (`stores.template`): which template-owned controls the Theme tab offers. */
  template?: string;
  name: string;
  nameAr?: string;
  logo?: string;
  logoAr?: string;
  favicon?: string;
  description?: string;
  descriptionAr?: string;
  theme: StoreTheme;
  email?: string;
  phone?: string;
  phoneAr?: string;
  whatsapp?: string;
  address?: string;
  addressAr?: string;
  /**
   * Optional explicit map URL (e.g. a Google / Apple Maps pin) the merchant
   * wants the storefront footer to link to. When present + `addressLink` is
   * true (or unset), the address text is wrapped in `<a href={addressUrl}>`.
   * Persisted at `store.settings.contact.addressUrl`.
   */
  addressUrl?: string;
  /**
   * Whether the storefront footer renders the address as a clickable link.
   * Defaults to `true` when undefined (matches the long-standing behaviour).
   * `false` keeps the address as plain text. Persisted at
   * `store.settings.contact.addressLink`.
   */
  addressLink?: boolean;
  socialLinks: {
    instagram?: string;
    facebook?: string;
    twitter?: string;
    tiktok?: string;
    youtube?: string;
    snapchat?: string;
    linkedin?: string;
    wikidata?: string;
    wikipedia?: string;
  };
  /**
   * Bucket E1 (2026-05-17) — opt-in blog module. When false the public
   * /blog routes 404 and the homepage BlogCarousel is hidden. Saved via
   * the generic PUT /stores/:id endpoint (updateStoreSchema accepts
   * `blogEnabled` as of the same date).
   */
  blogEnabled?: boolean;
}

export type BrandingTabId = 'branding' | 'theme' | 'contact' | 'social' | 'locations';

const BASE_THEME: StoreTheme = {
  // Ebda night (Ruling D1016-ORANGE-1, mirrors DEFAULT_THEME in @ebda/shared).
  primaryColor: '210 9% 4%',
  // Derived below: the storefront picks the ink from the primary (deriveBrandRoles) — white on
  // night, 19.7:1 (FU46 M-3).
  primaryForeground: '',
  secondaryColor: '220 14% 96%',
  secondaryForeground: '220 9% 46%',
  accentColor: '36 36% 95%',
  accentForeground: '36 40% 25%',
  backgroundColor: '0 0% 100%',
  foregroundColor: '224 71% 4%',
  cardColor: '0 0% 100%',
  cardForeground: '224 71% 4%',
  mutedColor: '220 14% 96%',
  mutedForeground: '220 9% 46%',
  borderColor: '220 13% 91%',
  fontFamily: 'default',
  borderRadius: 'md',
  backgroundPreset: 'none',
  showBrandBadge: false,
  showNewBadge: false,
  showQuickAdd: false,
  showBrandStory: true,
  showTrustStrip: true,
  trustStripLayout: 'horizontal',
};

export const DEFAULT_THEME: StoreTheme = {
  ...BASE_THEME,
  primaryForeground: deriveBrandRoles(BASE_THEME as never)['--primary-foreground'],
};

/**
 * Background-preset picker options — labels are translated via
 * `branding.theme.backgroundPreset.<value>` keys in the i18n bundle so
 * each option shows a localized name + description.
 */
export const BACKGROUND_PRESET_OPTIONS: Array<{
  value: NonNullable<StoreTheme['backgroundPreset']>;
  /** approximate two-tone preview swatches, displayed as small colored chips */
  swatches: [string, string];
}> = [
  { value: 'none', swatches: ['#FFFFFF', '#FFFFFF'] },
  { value: 'warmSand', swatches: ['#FAF7F2', '#F0EAE0'] },
  { value: 'coolGrey', swatches: ['#F8F8F8', '#EEEEEE'] },
  { value: 'pureWhite', swatches: ['#FFFFFF', '#FAFAFA'] },
  { value: 'brandColor', swatches: ['var(--brand-tint-1)', 'var(--brand-tint-2)'] },
];

export const FONT_OPTIONS: Array<{ value: string; key: string }> = [
  { value: 'default', key: 'default' },
  { value: 'serif', key: 'serif' },
  { value: 'modern', key: 'modern' },
  { value: 'rounded', key: 'rounded' },
];

export const BORDER_RADIUS_OPTIONS: Array<{ value: string; key: string }> = [
  { value: 'none', key: 'none' },
  { value: 'sm', key: 'sm' },
  { value: 'md', key: 'md' },
  { value: 'lg', key: 'lg' },
  { value: 'xl', key: 'xl' },
];

export const COLOR_PRESETS: Array<{ key: string; hex: string }> = [
  { key: 'orange', hex: '#FF6600' },
  { key: 'blue', hex: '#3B82F6' },
  { key: 'green', hex: '#16A34A' },
  { key: 'purple', hex: '#7C3AED' },
  { key: 'rose', hex: '#E11D48' },
  { key: 'teal', hex: '#0D9488' },
  { key: 'amber', hex: '#F59E0B' },
  { key: 'black', hex: '#171717' },
];

export const SOCIAL_PLATFORMS: Array<{
  key:
    | 'instagram'
    | 'facebook'
    | 'twitter'
    | 'tiktok'
    | 'youtube'
    | 'snapchat'
    | 'linkedin'
    | 'wikidata'
    | 'wikipedia';
  labelKey: string;
  placeholder: string;
}> = [
  { key: 'instagram', labelKey: 'instagram', placeholder: 'https://instagram.com/yourstore' },
  { key: 'facebook', labelKey: 'facebook', placeholder: 'https://facebook.com/yourstore' },
  { key: 'twitter', labelKey: 'twitter', placeholder: 'https://twitter.com/yourstore' },
  { key: 'tiktok', labelKey: 'tiktok', placeholder: 'https://tiktok.com/@yourstore' },
  { key: 'youtube', labelKey: 'youtube', placeholder: 'https://youtube.com/@yourstore' },
  { key: 'snapchat', labelKey: 'snapchat', placeholder: 'https://snapchat.com/add/yourstore' },
  { key: 'linkedin', labelKey: 'linkedin', placeholder: 'https://linkedin.com/company/yourstore' },
  { key: 'wikidata', labelKey: 'wikidata', placeholder: 'https://www.wikidata.org/wiki/Q12345' },
  {
    key: 'wikipedia',
    labelKey: 'wikipedia',
    placeholder: 'https://en.wikipedia.org/wiki/Your_Store',
  },
];
