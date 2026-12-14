import type {
  StoreLayoutSettings,
  CardSize,
  CardFrameWidth,
  CardFrameSize,
  CardGap,
  CardShape,
  CardAspect,
  CategoriesCaption,
  SizingContract,
} from './store-layout';
import { DEFAULT_LAYOUT_SETTINGS } from './store-layout';
import type { TemplateId } from './store-theme';
import { mapRetiredTemplate } from '../templates/legacy-skin-map';

/**
 * The shared structural baseline — demo-shop's real (already-tokenized) layout
 * with CONTENT stripped (hero images, marketing copy) and content-gating flags
 * reset to the safe new-store defaults (testimonials/reviews OFF — KW Law
 * 39/2014 fake-reviews posture). The Ebda templates derive from it via
 * `buildTemplateBaseline` (see below).
 *
 * Every color is a `token:*` ref so the Phase-1 brand engine paints it.
 */
export const BASE_BRANDED_LAYOUT: StoreLayoutSettings = {
  hero: {
    enabled: true,
    mode: 'slider',
    autoplayMs: 5000,
    slides: [],
    bgColor: 'token:primary',
    presentation: 'full-bleed',
    typography: { heading: { fontSize: '18px', textAlign: 'start' } },
  },
  categories: {
    enabled: true,
    layout: 'grid',
    captionPosition: 'below',
    desktopColumns: 3,
    mobileColumns: 2,
    bgColor: 'token:primary',
    cardGap: 'tight',
    cardSize: 'xxs',
    cardShape: 'rounded-square',
    showCardFrame: true,
    cardFrameColor: 'token:card',
    cardFrameStyle: 'shadow',
    cardFrameWidth: 'normal',
    cardFrameSize: 'normal',
    typography: {
      kicker: { color: 'token:card' },
      seeAll: { color: 'token:card', fontSize: '16px' },
      heading: { color: 'token:card', textAlign: 'center' },
      subtitle: { color: 'token:card', fontSize: '16px', textAlign: 'start' },
    },
  },
  newArrivals: {
    enabled: true,
    limit: 16,
    bgColor: 'token:card',
    cardGap: 'tight',
    cardSize: 'xs',
    cardShape: 'rounded-square',
    cardAspect: 'theme',
    showCardFrame: true,
    cardFrameColor: 'token:primary',
    cardFrameStyle: 'soft',
    cardFrameWidth: 'normal',
    cardFrameSize: 'normal',
    typography: {
      seeAll: { color: 'token:primary', textDecoration: 'none' },
      heading: { color: 'token:primary', textAlign: 'start' },
      subtitle: { color: 'token:primary' },
      productName: { color: 'token:primary' },
      productPrice: { color: 'token:primary' },
    },
  },
  bestSellers: {
    enabled: true,
    limit: 12,
    bgColor: 'token:primary',
    cardGap: 'tight',
    cardSize: 'xs',
    cardShape: 'rounded-square',
    cardAspect: 'theme',
    showCardFrame: true,
    cardFrameColor: 'token:card',
    cardFrameStyle: 'soft',
    cardFrameWidth: 'normal',
    cardFrameSize: 'normal',
    typography: {
      seeAll: { color: 'token:card' },
      heading: { color: 'token:card', textAlign: 'start' },
      productCta: { color: 'token:foreground' },
    },
  },
  filterSidebar: { enabled: true, defaultOpen: true },
  testimonials: {
    enabled: false, // reset from demo-shop's `true` — new stores start off
    minRating: 4,
    verifiedOnly: true,
    bgColor: 'token:primary',
    typography: { heading: { color: 'token:secondary', textAlign: 'start' } },
  },
  reviewSection: { enabled: false },
  trustStrip: { bgColor: 'token:card' },
  footer: { bgColor: 'token:primary' },
  productsPage: {},
  productDetailPage: {},
  categoriesPage: {},
  checkoutPage: {},
  cartPage: {},
  productCardDefaults: {
    cardSize: 'xxs',
    cardShape: 'rounded-square',
    cardFrameSize: 'compact',
    showCardFrame: true,
    cardFrameColor: 'token:primary',
  },
  sizing: {
    heroAspect: '2.45:1',
    productImageAspect: '1:1',
    categoryImageAspect: '1:1',
  },
};

/** The per-template identity — distinct numbers on the shared scale. */
export interface TemplateIdentity {
  productCardSize: CardSize; // newArrivals + bestSellers + productCardDefaults
  categoryCardSize: CardSize;
  frameWidth: CardFrameWidth;
  frameSize: CardFrameSize;
  cardGap: CardGap;
  desktopColumns: 2 | 3 | 4;
  mobileColumns: 1 | 2 | 3;
  cardShape: CardShape;
  productAspect: CardAspect; // newArrivals/bestSellers cardAspect
  productImageAspect: SizingContract['productImageAspect'];
  // Category-card identity — kept SEPARATE from the product cardShape so each
  // template's category grid reads distinctly (circle / square / overlay / …)
  // without turning product cards into circles. Amplified 2026-06-06 so the
  // demos + every store on a template show a genuinely different category look.
  categoryShape: CardShape;
  categoryCaption: CategoriesCaption; // 'below' | 'overlay'
  categoryShowFrame: boolean;
}

// Structured-clone-free deep clone good enough for plain JSON layout objects.
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/**
 * Apply a template identity to a deep clone of BASE_BRANDED_LAYOUT. Only the
 * size/frame/column/aspect knobs change; all token colors + typography +
 * section toggles stay from the base, so every template stays on-brand and
 * internally consistent while reading proportionally distinct.
 */
export function buildTemplateBaseline(identity: TemplateIdentity): StoreLayoutSettings {
  const b = clone(BASE_BRANDED_LAYOUT);

  b.categories.cardSize = identity.categoryCardSize;
  b.categories.desktopColumns = identity.desktopColumns;
  b.categories.mobileColumns = identity.mobileColumns;
  b.categories.cardFrameWidth = identity.frameWidth;
  b.categories.cardFrameSize = identity.frameSize;
  b.categories.cardGap = identity.cardGap;
  // Category-specific identity (distinct from product cardShape).
  b.categories.cardShape = identity.categoryShape;
  b.categories.captionPosition = identity.categoryCaption;
  b.categories.showCardFrame = identity.categoryShowFrame;

  for (const carousel of [b.newArrivals, b.bestSellers]) {
    carousel.cardSize = identity.productCardSize;
    carousel.cardFrameWidth = identity.frameWidth;
    carousel.cardFrameSize = identity.frameSize;
    carousel.cardGap = identity.cardGap;
    carousel.cardShape = identity.cardShape;
    carousel.cardAspect = identity.productAspect;
  }

  if (b.productCardDefaults) {
    b.productCardDefaults.cardSize = identity.productCardSize;
    b.productCardDefaults.cardFrameSize = identity.frameSize;
    b.productCardDefaults.cardShape = identity.cardShape;
  }

  b.sizing.productImageAspect = identity.productImageAspect;

  return b;
}

/**
 * The identity every Ebda template builds its layout baseline from (stark catalog: bare SQUARE
 * tiles, no frame, caption below). It was one entry of a five-skin table; the other
 * four identities went with the skins (Ruling SKIN-DEL-1).
 */
export const BASE_IDENTITY: TemplateIdentity = {
  productCardSize: 'sm',
  categoryCardSize: 'xs',
  frameWidth: 'thin',
  frameSize: 'spacious',
  cardGap: 'loose',
  desktopColumns: 4,
  mobileColumns: 3,
  cardShape: 'square',
  productAspect: 'square',
  productImageAspect: '1:1',
  categoryShape: 'square',
  categoryCaption: 'below',
  categoryShowFrame: false,
};

/**
 * Dahab (jewellery). Not an identity delta on the branded base: that base paints whole sections
 * in `token:primary` / `token:card` blocks, which on a look with a committed ground (Workshop's
 * teal) would flood the page. Dahab keeps every section on the page token and lets the looks
 * (Ruling B5-3: tokens, section mix, bands) and the pack carry colour, so the base's section
 * colours and typography colours are dropped here. The layout is colour-free, so it is the
 * neutral base as it stands.
 */
export function buildDahabBaseline(): StoreLayoutSettings {
  const b = clone(BASE_BRANDED_LAYOUT);
  b.hero = {
    enabled: true,
    mode: 'slider',
    autoplayMs: 6000,
    slides: [],
    presentation: 'full-bleed',
  };
  b.categories = {
    enabled: true,
    layout: 'grid',
    captionPosition: 'below',
    desktopColumns: 4,
    mobileColumns: 2,
    cardGap: 'normal',
    cardSize: 'md',
    cardShape: 'portrait',
    showCardFrame: false,
  };
  for (const key of ['newArrivals', 'bestSellers'] as const) {
    b[key] = {
      enabled: true,
      limit: key === 'newArrivals' ? 8 : 12,
      cardGap: 'normal',
      cardSize: 'md',
      cardShape: 'square',
      cardAspect: 'portrait',
      showCardFrame: false,
    };
  }
  b.testimonials = { enabled: true, minRating: 4, verifiedOnly: true };
  b.trustStrip = {};
  b.footer = {};
  b.productCardDefaults = { cardSize: 'md', cardShape: 'square', showCardFrame: false };
  b.sizing = { heroAspect: '16:9', productImageAspect: '3:4', categoryImageAspect: '3:4' };
  return b;
}

function buildQamarBaseline(): StoreLayoutSettings {
  const b = buildTemplateBaseline(BASE_IDENTITY);
  b.footer = {};
  b.productCardDefaults = { ...b.productCardDefaults, showCardFrame: false };
  return b;
}

/**
 * Souq (Phase B2, Ruling B2-1): the minimal identity with the footer on the section-alt surface
 * for the same reason as Qamar (B1-25): the shared footer paints muted links, unreadable on Night
 * souq's Night primary (brass). Cards keep their frame (a catalogue card is a framed tile).
 */
function buildSouqBaseline(): StoreLayoutSettings {
  const b = buildTemplateBaseline(BASE_IDENTITY);
  b.footer = {};
  // Ruling B2-22: a Souq look owns its section bands (Night's inverse band, the others sit on the
  // page). The branded base paints whole sections in `token:primary` with `token:card` headings,
  // which a fresh store that applies Catalogue or Showroom would show as a cobalt category band
  // with ink captions at 3.2:1. Like Dahab, the base's section colours and typography colours are
  // dropped here; the looks and the pack carry the colour.
  delete b.hero.bgColor;
  for (const section of [b.categories, b.newArrivals, b.bestSellers, b.testimonials]) {
    delete section.bgColor;
    delete section.typography;
  }
  // The listing / search / related card keeps its frame (B2-13) but in the neutral border token:
  // a primary-coloured box round every card is a second loud accent (quality bar: one accent).
  // design.md compact sizing: 'compact' padding so the photo fills the card (was 'spacious': a
  // 110px thumb inside a 170px card, STOP-2 taste P1-1).
  if (b.productCardDefaults) {
    b.productCardDefaults.cardFrameColor = 'token:border';
    b.productCardDefaults.cardFrameSize = 'compact';
  }
  return b;
}

/** The packaged per-template baselines. Stores with empty layout inherit by template. */
export const TEMPLATE_LAYOUT_BASELINES: Record<TemplateId, StoreLayoutSettings> = {
  dahab: buildDahabBaseline(),
  // The look owns the card ratio on a look store (LOOKS-15); minimal is the fallback.
  // Footer: the section-alt surface, not `token:primary`. The shared minimal footer paints
  // `text-muted-foreground` links, which are unreadable on every Qamar look's primary
  // (Atelier ink 2.6:1, Vitrine teal, Lookbook moon silver). Cards: no frame on any surface that
  // reads productCardDefaults (PDP related row, PLP, search), as on the home sections - the
  // photo is the card (B1-1). STOP 1 critique, Ruling B1-25.
  qamar: buildQamarBaseline(),
  souq: buildSouqBaseline(),
  // Ruling B3-1: Jasmine owns chrome only, same shape as Souq (looks own the section bands).
  jasmine: buildSouqBaseline(),
  // Ruling B4-1: Lamma owns chrome only, same shape as Souq and Jasmine.
  lamma: buildSouqBaseline(),
};

/** Safe lookup. Unknown id → the bare global default (back-compat behavior). */
export function getTemplateBaseline(templateId: TemplateId): StoreLayoutSettings {
  const key = mapRetiredTemplate(templateId) as TemplateId;
  return TEMPLATE_LAYOUT_BASELINES[key] ?? DEFAULT_LAYOUT_SETTINGS;
}

const HERO_ASPECT_CSS: Record<string, string> = {
  '2.45:1': '2.45/1',
  '16:9': '16/9',
  '4:3': '4/3',
};

/**
 * The CSS aspect-ratio the shop draws the hero banner in from `sm` up, from Page settings > Image
 * shapes > Hero banner (`layout.sizing.heroAspect`). A store whose value is its template's own
 * baseline made no choice and keeps the banner it has today (`undefined`); only a different pick
 * changes the shop.
 */
export function heroAspectCss(
  chosen: string | null | undefined,
  templateId: TemplateId
): string | undefined {
  if (!chosen || chosen === getTemplateBaseline(templateId).sizing.heroAspect) return undefined;
  return HERO_ASPECT_CSS[chosen];
}

/**
 * Page settings > Image shapes > Product photos / Category photos: the shape the shop draws the
 * photos of product cards and category tiles in. Like `heroAspectCss`, a value equal to the
 * template's own baseline is no choice (`undefined` = every card keeps the look it has today).
 */
export function productPhotoAspect(
  chosen: string | null | undefined,
  templateId: TemplateId
): '1:1' | '3:4' | undefined {
  if (chosen !== '1:1' && chosen !== '3:4') return undefined;
  return chosen === getTemplateBaseline(templateId).sizing.productImageAspect ? undefined : chosen;
}

export function categoryPhotoAspect(
  chosen: string | null | undefined,
  templateId: TemplateId
): '1:1' | '3:4' | '2:3' | undefined {
  if (chosen !== '1:1' && chosen !== '3:4' && chosen !== '2:3') return undefined;
  return chosen === getTemplateBaseline(templateId).sizing.categoryImageAspect ? undefined : chosen;
}
