// @vitest-environment jsdom
/**
 * Launch blocker 32 (SEARCH-T5-9 residual, Ruling PIXEL-CONSENT-1): no pixel request of any kind
 * before marketing consent, for every provider, and no pixel provider ever initialises on a URL
 * whose query carries a typed term, an email, a phone or a one-time token (the pixels read the
 * page URL themselves and send it to their network).
 *
 * "Request" here = a rendered pixel <script> (the only way a provider library or its first
 * PageView is loaded), a call into a provider global, a fetch, a beacon or an <img> ping.
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { MarketingPixels } from '@ebda/shared';

vi.mock('next/script', () => ({
  __esModule: true,
  default: ({ id, src, children }: { id?: string; src?: string; children?: string }) =>
    React.createElement('script', { id, src, 'data-inline': children ?? '' }),
}));
let urlSearch = '';
let urlPath = '/';
let consentValue: { marketing: boolean } | null = null;
vi.mock('next/navigation', () => ({
  usePathname: () => urlPath,
  useSearchParams: () => new URLSearchParams(urlSearch),
}));
vi.mock('../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: () => true }),
}));
vi.mock('../../contexts/ConsentContext', () => ({
  useConsent: () => ({ consent: consentValue }),
}));

import {
  MarketingPixelsProvider,
  trackAddToCart,
  trackAddToWishlist,
  trackInitiateCheckout,
  trackLead,
  trackPurchase,
  trackSearch,
  trackViewContent,
} from '../MarketingPixels';

const ALL: MarketingPixels = {
  meta: { enabled: true, pixelId: '123456' },
  tiktok: { enabled: true, pixelId: 'TT123' },
  snapchat: { enabled: true, pixelId: 'SN123' },
  twitter: { enabled: true, pixelId: 'TW123' },
  pinterest: { enabled: true, tagId: 'PI123' },
  googleAnalytics: { enabled: true, measurementId: 'G-ABCDEF1234' },
  googleTagManager: { enabled: true, containerId: 'GTM-ABC1234' },
  googleAds: { enabled: true, conversionId: 'AW-123456789', conversionLabel: 'AbC123def' },
} as MarketingPixels;

const GLOBALS = ['fbq', 'ttq', 'snaptr', 'gtag', 'twq', 'pintrk'] as const;
let spies: Record<string, ReturnType<typeof vi.fn>>;
let net: ReturnType<typeof vi.fn>;

function installProviderGlobals() {
  spies = {};
  for (const g of GLOBALS) {
    spies[g] = vi.fn();
    (window as unknown as Record<string, unknown>)[g] =
      g === 'ttq' ? { page: spies[g], track: spies[g] } : spies[g];
  }
}
const providerCalls = () => Object.values(spies).reduce((n, s) => n + s.mock.calls.length, 0);

beforeEach(() => {
  urlSearch = '';
  urlPath = '/';
  window.history.replaceState(null, '', '/');
  consentValue = null;
  net = vi.fn();
  vi.stubGlobal('fetch', net);
  Object.defineProperty(navigator, 'sendBeacon', { value: net, configurable: true });
  installProviderGlobals();
});
afterEach(() => {
  cleanup();
  for (const g of GLOBALS) delete (window as unknown as Record<string, unknown>)[g];
  vi.unstubAllGlobals();
});

function mount() {
  const { container } = render(<MarketingPixelsProvider pixels={ALL} />);
  return [...container.querySelectorAll('script')].map(s => s.id);
}

function fireEveryEvent() {
  trackViewContent({ contentId: 'p', contentName: 'n' });
  trackAddToCart({ contentId: 'p', contentName: 'n' });
  trackInitiateCheckout({ contentIds: ['p'], numItems: 1, value: 1 });
  trackSearch({ searchString: 'shoes' });
  trackAddToWishlist({ contentId: 'p', contentName: 'n' });
  trackLead({ contentName: 'n' });
  return trackPurchase({ orderId: 'o', contentIds: ['p'], numItems: 1, value: 1 });
}

describe('no pixel traffic before marketing consent (every provider)', () => {
  for (const [label, consent] of [
    ['undecided (null)', null],
    ['rejected', { marketing: false }],
  ] as const) {
    it(`${label}: renders no provider script, calls no provider, makes no request`, () => {
      consentValue = consent;
      expect(mount()).toEqual([]);
      expect(providerCalls()).toBe(0);
      expect(net).not.toHaveBeenCalled();
    });

    it(`${label}: every track* helper is a no-op even if a provider global exists`, () => {
      consentValue = consent;
      mount();
      expect(fireEveryEvent()).toBe(false);
      expect(providerCalls()).toBe(0);
      expect(net).not.toHaveBeenCalled();
    });
  }

  it('control: with consent on a clean URL every provider loads and PageView fires', () => {
    consentValue = { marketing: true };
    const ids = mount();
    expect(ids).toEqual(
      expect.arrayContaining(['gtm', 'ga4', 'meta-pixel', 'tiktok-pixel', 'snapchat-pixel'])
    );
    expect(spies.fbq).toHaveBeenCalledWith('track', 'PageView');
    expect(fireEveryEvent()).toBe(true);
    expect(providerCalls()).toBeGreaterThan(5);
  });
});

describe('no pixel on a URL that carries a term, an email, a phone or a token', () => {
  it.each([
    '?q=01012345678',
    '?search=%D9%85%D9%86%D9%89',
    '?email=a%40b.com',
    '?phone=01012345678',
    '?token=abc123',
    '?restore=abc123',
    '?waToken=abc123',
  ])('consented, %s: no script, no PageView, no event', search => {
    consentValue = { marketing: true };
    urlSearch = search;
    expect(mount()).toEqual([]);
    expect(providerCalls()).toBe(0);
    expect(fireEveryEvent()).toBe(false);
    expect(providerCalls()).toBe(0);
    expect(net).not.toHaveBeenCalled();
  });

  it('a harmless query (sort, category, utm) does not switch the pixels off', () => {
    consentValue = { marketing: true };
    urlSearch = '?sort=newest&category=c1&utm_source=meta';
    expect(mount()).toContain('meta-pixel');
  });
});

describe('emailed sign-in links keep the credential in the #fragment: the pixels stay off', () => {
  beforeEach(() => {
    consentValue = { marketing: true };
  });

  it.each(['#token=abc123', '#code=482913', '#a=1&token=abc123'])(
    'an ordinary page opened with %s: no provider script, no call, no request',
    hash => {
      window.history.replaceState(null, '', `/en/products/x${hash}`);
      urlPath = '/en/products/x';
      expect(mount()).toEqual([]);
      expect(providerCalls()).toBe(0);
      expect(net).not.toHaveBeenCalled();
    }
  );

  it.each(['/en/auth/reset-password', '/ar/auth/verify-email', '/auth/reset-password'])(
    'the sign-in page %s itself gets no pixel, with a clean address bar too',
    path => {
      window.history.replaceState(null, '', path);
      urlPath = path;
      expect(mount()).toEqual([]);
      expect(providerCalls()).toBe(0);
    }
  );

  it('a harmless fragment does not switch the pixels off', () => {
    window.history.replaceState(null, '', '/en/products/x#reviews');
    urlPath = '/en/products/x';
    expect(mount()).toContain('meta-pixel');
  });

  it('the fragment is read after mount and again on a hash change (a later #token= switches them off)', async () => {
    window.history.replaceState(null, '', '/en/products/x');
    urlPath = '/en/products/x';
    const { container } = render(<MarketingPixelsProvider pixels={ALL} />);
    expect(container.querySelector('script#meta-pixel')).not.toBeNull();
    const { act } = await import('@testing-library/react');
    act(() => {
      window.history.replaceState(null, '', '/en/products/x#token=abc123');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(container.querySelector('script#meta-pixel')).toBeNull();
  });
});

/**
 * A paid order returns the shopper to /checkout/success with the gateway's own signed parameters (a `signature`, an `hmac`, a
 * `cardDataToken`). Those are the gateway's, scrubbed from Sentry and PostHog, and they must NOT switch the pixels off: the
 * browser Purchase event and the Google Ads conversion fire on exactly this page. Each address below is built from what the
 * provider adapter sends as its success return (`returnUrls.success`) and what the gateway appends to it.
 */
const GATEWAY_RETURNS: Record<string, string> = {
  kashier:
    '?orderId=ord_1&merchantOrderId=m_1&paymentStatus=SUCCESS&signature=9f2c1ab&cardDataToken=ct_123&mode=live&currency=EGP',
  paymob:
    '?id=555&success=true&pending=false&amount_cents=34500&order=777&hmac=ab12cd34&orderId=ord_1',
  geidea: '?orderId=ord_1&merchantReferenceId=m_1&signature=sig_1&responseCode=000',
  fawry:
    '?orderId=ord_1&type=ChargeResponse&referenceNumber=987&merchantRefNumber=m_1&statusCode=200&messageSignature=ms_1',
  'redirect after a webhook confirm': '?transaction=tx_1',
  instapay: '?orderId=ord_1&instapay=1',
  cod: '?orderId=ord_1&cod=1',
};

describe('payment returns keep the pixels on and fire Purchase once', () => {
  beforeEach(() => {
    consentValue = { marketing: true };
    urlPath = '/checkout/success';
  });

  it.each(Object.entries(GATEWAY_RETURNS))('%s return address', (_name, search) => {
    urlSearch = search;
    window.history.replaceState(null, '', `/checkout/success${search}`);
    const ids = mount();
    expect(ids).toContain('meta-pixel');
    expect(trackPurchase({ orderId: 'ord_1', contentIds: ['p'], numItems: 1, value: 345 })).toBe(
      true
    );
    const purchases = spies.fbq.mock.calls.filter(c => c[0] === 'track' && c[1] === 'Purchase');
    expect(purchases).toHaveLength(1);
  });

  it('every provider adapter that returns the shopper to the success URL has an address above', () => {
    const dir = path.resolve(__dirname, '../../../../api/src/services/payment-providers');
    const redirecting = fs
      .readdirSync(dir)
      .filter(f => f.endsWith('.provider.ts'))
      .filter(f => fs.readFileSync(path.join(dir, f), 'utf8').includes('returnUrls.success'))
      .map(f => f.replace('.provider.ts', ''));
    expect(redirecting.length).toBeGreaterThan(0);
    for (const name of redirecting) expect(Object.keys(GATEWAY_RETURNS), name).toContain(name);
  });

  it('a vendor that throws reaches no caller, and the other networks still fire', () => {
    consentValue = { marketing: true };
    mount();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    spies.fbq.mockImplementation(() => {
      throw new Error('fbq blew up');
    });
    expect(() => fireEveryEvent()).not.toThrow();
    expect(fireEveryEvent()).toBe(true);
    expect(spies.gtag).toHaveBeenCalledWith('event', 'purchase', expect.anything());
    spies.fbq.mockReset();
  });
});
