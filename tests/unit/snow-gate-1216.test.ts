// SNOW-EFFECT-1216 store side: the path-normalised gate, the theme keys and the editor schema.
import { describe, expect, it } from 'vitest';
import {
  draftThemeSchema,
  isSnowExcludedPath,
  snowPathSegments,
  storeSnowGate,
  THEME_SETTINGS_SCHEMA,
} from '@ebda/shared';
import { snowGate } from '@ebda/shared/snowfall';
import { themeSchema } from '../../apps/api/src/lib/theme-schema';

const ON = { snowEnabled: true };
const gate = (
  pathname: string,
  extra: Partial<Parameters<typeof storeSnowGate>[0]> = {},
  theme: Record<string, unknown> = ON
) => storeSnowGate({ theme, pathname, reducedMotion: false, isPhone: false, ...extra }).show;

/** Every page that must stay calm, in every URL shape a storefront serves: bare, locale, store-slug prefix, both. */
const EXCLUDED = [
  'checkout',
  'cart',
  'account',
  'auth',
  'login',
  'register',
  'orders',
  'order',
  'o',
  'review',
  'returns',
  'return',
  'pay',
  'payment',
  'payments',
  'invoice',
  'invoices',
  'track',
  'affiliate',
];
const SHAPES = (page: string) => [
  `/${page}`, // store subdomain or custom domain, no locale
  `/${page}/`,
  `/ar/${page}`, // locale path
  `/en/${page}`,
  `/shop/${page}`, // store slug prefix
  `/shop/en/${page}`, // store slug prefix + locale: the shape the foundation gate misses
  `/shop/ar/${page}/step-2`, // deeper than three segments
  `/en/${page}/123/confirmation`, // the page is not the last segment
  `/a/b/c/${page}`,
];

describe('the foundation gate alone misses a deep path (why the store has its own)', () => {
  it('snowGate on /shop/en/checkout lets it snow', () => {
    expect(
      snowGate({
        enabled: true,
        pathname: '/shop/en/checkout',
        reducedMotion: false,
        isPhone: false,
        onPhones: undefined,
      })
    ).toBe(true);
  });
});

describe('storeSnowGate: every excluded page on every path shape', () => {
  for (const page of EXCLUDED)
    it(`${page}: no snow on any shape`, () => {
      for (const p of SHAPES(page)) expect(gate(p), p).toBe(false);
    });

  it('snows on ordinary pages, with and without a locale or a store prefix', () => {
    for (const p of [
      '/',
      '/ar',
      '/en',
      '/products',
      '/ar/products/abaya',
      '/en/categories/dresses',
      '/shop',
      '/shop/en',
      '/shop/en/products/blue-shirt',
      '/blog/winter-sale',
      '/about',
      '/faq',
    ])
      expect(gate(p), p).toBe(true);
  });
});

describe('storeSnowGate: path disguises are normalised', () => {
  it('case, repeated slashes, trailing slash, dot segments, query and hash', () => {
    for (const p of [
      '/CHECKOUT',
      '/En/Cart',
      '//checkout',
      '/shop//en///checkout/',
      '/en/./checkout',
      '/en/products/../checkout',
      '/checkout?step=2',
      '/en/cart#top',
      '/checkout/?a=/home',
    ])
      expect(gate(p), p).toBe(false);
  });
  it('percent-encoded and double-encoded segments', () => {
    for (const p of ['/%63heckout', '/en/%43art', '/shop/%2563heckout', '/%2e/checkout'])
      expect(gate(p), p).toBe(false);
  });
  it('a file extension or matrix parameter does not hide the page', () => {
    for (const p of [
      '/checkout.html',
      '/en/cart.json',
      '/cart;jsessionid=1',
      '/shop/en/orders.php',
    ])
      expect(gate(p), p).toBe(false);
  });
  it('a bad percent escape is kept as text, not thrown on', () => {
    expect(() => gate('/%E0%A4%A/checkout')).not.toThrow();
    expect(gate('/%E0%A4%A/checkout')).toBe(false);
    expect(gate('/%E0%A4%A/products')).toBe(true);
  });
  it('a page that only contains the word is not excluded', () => {
    for (const p of ['/products/cartwheel-dress', '/ar/blog/accountability', '/en/orderly-home'])
      expect(gate(p), p).toBe(true);
  });
  it('segments come out lower case, decoded, without dots', () => {
    expect(snowPathSegments('/Shop//EN/%43heckout.html?x=1#y')).toEqual(['shop', 'en', 'checkout']);
    expect(isSnowExcludedPath('/shop/en/checkout')).toBe(true);
  });
});

describe('storeSnowGate: the merchant and the visitor', () => {
  it('off unless the switch is exactly true', () => {
    for (const theme of [
      {},
      { snowEnabled: false },
      { snowEnabled: 'true' },
      { snowEnabled: 1 },
      null,
    ])
      expect(gate('/', {}, theme as never)).toBe(false);
  });
  it('reduced motion: never', () => expect(gate('/', { reducedMotion: true })).toBe(false));
  it('phones: on by default, off when the merchant said no, other devices unaffected', () => {
    expect(gate('/', { isPhone: true })).toBe(true);
    expect(gate('/', { isPhone: true }, { ...ON, snowOnPhones: false })).toBe(false);
    expect(gate('/', { isPhone: false }, { ...ON, snowOnPhones: false })).toBe(true);
    expect(gate('/', { isPhone: true }, { ...ON, snowOnPhones: true })).toBe(true);
  });
  it('density: low unless medium', () => {
    const d = (v: unknown) =>
      storeSnowGate({
        theme: { ...ON, snowDensity: v },
        pathname: '/',
        reducedMotion: false,
        isPhone: false,
      }).density;
    expect(d('medium')).toBe('medium');
    expect(d('low')).toBe('low');
    expect(d('huge')).toBe('low');
    expect(d(undefined)).toBe('low');
  });
});

describe('the theme keys are accepted, typed and bounded', () => {
  it('the editor declares the switch, density and phones, with Arabic labels', () => {
    const effects = THEME_SETTINGS_SCHEMA.find(g => g.id === 'effects')!;
    // santaHatEnabled is the fourth effect, declared after the snow trio in the schema
    expect(effects.settings.map(s => s.id)).toEqual([
      'snowEnabled',
      'snowDensity',
      'snowOnPhones',
      'santaHatEnabled',
    ]);
    expect(effects.settings[0].labelAr).toBe('تأثير التلج');
    for (const s of effects.settings) expect(s.labelAr.length).toBeGreaterThan(0);
    expect(effects.settings[1].options?.map(o => o.value)).toEqual(['low', 'medium']);
  });
  it('the draft theme takes them with the right types', () => {
    expect(
      draftThemeSchema.safeParse({ snowEnabled: true, snowDensity: 'medium', snowOnPhones: false })
        .success
    ).toBe(true);
    expect(draftThemeSchema.safeParse({ snowEnabled: 'yes' }).success).toBe(false);
    expect(draftThemeSchema.safeParse({ snowOnPhones: 1 }).success).toBe(false);
  });
  it('the API theme PUT takes them, rejects a non-boolean and an unknown density, and null deletes', () => {
    expect(
      themeSchema.safeParse({ snowEnabled: true, snowDensity: 'low', snowOnPhones: true }).success
    ).toBe(true);
    expect(themeSchema.safeParse({ snowEnabled: null, snowDensity: null }).success).toBe(true);
    expect(themeSchema.safeParse({ snowEnabled: 'true' }).success).toBe(false);
    expect(themeSchema.safeParse({ snowOnPhones: 'no' }).success).toBe(false);
    expect(themeSchema.safeParse({ snowDensity: 'blizzard' }).success).toBe(false);
  });
});
