/**
 * Emailed one-time links carry their credential in the URL #fragment (the owner links `#code=`, the staff invite `#token=`, and
 * now the shopper verify and reset links `#token=`). A fragment is not sent to our servers, but browser SDKs record the full page
 * address, so the scrubbers must treat `#` as the start of a parameter exactly like `?` and `&`: error events, breadcrumbs (from
 * and to) and analytics captures never carry the value. A harmless fragment (`#reviews`) stays readable.
 */
import { describe, it, expect } from 'vitest';
import {
  pageBlockedForThirdParties,
  redactUrlSecrets,
  scrubHistoryEntryQuery,
  scrubPostHogCapture,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
} from '../utils/sentry-url-scrub';

const TOKEN = 's1~' + 'ab'.repeat(32);
const CODE = '482913';

const LINKS = [
  `https://shop.ebda.app/en/auth/reset-password#token=${TOKEN}`,
  `https://shop.ebda.app/ar/auth/verify-email#token=${TOKEN}`,
  // links mailed before the token moved to the fragment keep working, and stay protected until they expire
  `https://shop.ebda.app/en/auth/verify-email?token=${TOKEN}`,
  `https://shop.ebda.app/ar/auth/reset-password?token=${TOKEN}`,
  `https://store.ebda.app/accept-invite#token=${TOKEN}`,
  `https://store.ebda.app/reset-password?email=owner%40shop.test#code=${CODE}`,
  `https://store.ebda.app/verify-email?email=owner%40shop.test#code=${CODE}`,
];
const SECRETS = [TOKEN, CODE];
const leaked = (v: unknown) => SECRETS.some(s => JSON.stringify(v).includes(s));

describe('redactUrlSecrets treats # as the start of a parameter', () => {
  it.each(LINKS)('%s', link => {
    const out = redactUrlSecrets(link);
    expect(leaked(out)).toBe(false);
    expect(out).toContain('[Filtered]');
  });

  it('keeps the path, the address and a following parameter readable', () => {
    expect(redactUrlSecrets(`/en/auth/reset-password#token=${TOKEN}&lang=ar`)).toBe(
      '/en/auth/reset-password#token=[Filtered]&lang=ar'
    );
    // the address is a personal field the scrubber already hides; the page and the fragment key stay readable
    expect(redactUrlSecrets(`/reset-password?email=a%40b.test#code=${CODE}`)).toBe(
      '/reset-password?email=[Filtered]#code=[Filtered]'
    );
  });

  it('a harmless fragment stays readable', () => {
    for (const s of ['/en/products/x#reviews', '/en/products/x#reviews=open', '/a#section=top']) {
      expect(redactUrlSecrets(s)).toBe(s);
    }
  });

  it('a `code` outside a fragment is untouched (a coupon code in a query stays debuggable)', () => {
    expect(redactUrlSecrets('/cart?code=SUMMER10')).toBe('/cart?code=SUMMER10');
  });
});

describe('pageBlockedForThirdParties (pixels, analytics and session capture stay off these pages)', () => {
  const at = (url: string) => {
    const u = new URL(url);
    return pageBlockedForThirdParties({ pathname: u.pathname, search: u.search, hash: u.hash });
  };
  it.each(LINKS)('blocks %s', link => expect(at(link)).toBe(true));
  it('blocks the pages even with a clean address bar, with or without a language prefix', () => {
    for (const p of [
      '/auth/reset-password',
      '/en/auth/reset-password',
      '/ar/auth/verify-email',
      '/reset-password',
      '/verify-email',
      '/accept-invite',
    ])
      expect(at(`https://shop.ebda.app${p}`), p).toBe(true);
  });
  it('gives the same answer on a custom domain and on a <slug>.ebda.app host (the host is never read)', () => {
    for (const host of ['shop.ebda.app', 'ameliaaurum.com', 'www.shop.example']) {
      expect(at(`https://${host}/en/auth/reset-password#token=abc`), host).toBe(true);
      expect(at(`https://${host}/ar/auth/verify-email`), host).toBe(true);
      expect(at(`https://${host}/en/products/x#reviews`), host).toBe(false);
    }
  });
  it('a credential in the fragment of any page blocks it; a harmless fragment does not', () => {
    expect(at('https://shop.ebda.app/en/p/x#token=abc')).toBe(true);
    expect(at('https://shop.ebda.app/en/p/x#code=1234')).toBe(true);
    expect(at('https://shop.ebda.app/en/p/x#reviews')).toBe(false);
    expect(at('https://shop.ebda.app/en/p/x?sort=new#reviews')).toBe(false);
  });
});

describe('error events, breadcrumbs and analytics never carry a fragment credential', () => {
  it.each(LINKS)(
    'Sentry event: request url, transaction, breadcrumbs (from and to), spans: %s',
    link => {
      const out = scrubSentryEvent({
        transaction: link,
        request: { url: link, headers: { referer: link } },
        breadcrumbs: [
          { category: 'navigation', data: { from: link, to: '/' } },
          { category: 'navigation', data: { from: '/', to: link } },
          { category: 'fetch', data: { url: link } },
          { category: 'console', message: `opened ${link}` },
        ],
        spans: [{ description: `GET ${link}`, data: { 'url.full': link } }],
      });
      expect(leaked(out)).toBe(false);
    }
  );

  it.each(LINKS)('Sentry breadcrumb, from and to: %s', link => {
    expect(
      leaked(scrubSentryBreadcrumb({ category: 'navigation', data: { from: link, to: '/' } }))
    ).toBe(false);
    expect(
      leaked(scrubSentryBreadcrumb({ category: 'navigation', data: { from: '/', to: link } }))
    ).toBe(false);
  });

  it.each(LINKS)('PostHog capture: $current_url, $referrer, initial and elements: %s', link => {
    const out = scrubPostHogCapture({
      event: '$pageview',
      properties: {
        $current_url: link,
        $referrer: link,
        $initial_current_url: link,
        $elements_chain: `a:attr__href="${link}"nth-child="1"`,
      },
    });
    expect(leaked(out)).toBe(false);
  });

  it('a harmless fragment survives the whole event', () => {
    const out = scrubSentryEvent({ request: { url: 'https://s.ebda.app/en/p/x#reviews' } });
    expect(out.request.url).toBe('https://s.ebda.app/en/p/x#reviews');
  });
});

describe('scrubHistoryEntryQuery (the router keeps the rendered query in history.state)', () => {
  const entry = (search: string) => ({
    __NA: true,
    __PRIVATE_NEXTJS_INTERNALS_TREE: {
      tree: [
        '',
        { children: ['reset-password', { children: ['__PAGE__', {}, null, null, 0, search] }] },
      ],
      renderedSearch: search,
    },
  });
  const fake = (state: unknown) => {
    const h = { state, replaceState: (s: unknown) => void (h.state = s) };
    return h;
  };

  it('swaps the old query for the new one everywhere in the entry and keeps the router keys', () => {
    const old = `?token=${TOKEN}&utm_source=mail`;
    const h = fake(entry(old));
    scrubHistoryEntryQuery(old, '?utm_source=mail', h as unknown as History);
    expect(JSON.stringify(h.state)).not.toContain(TOKEN);
    expect((h.state as { __NA: boolean }).__NA).toBe(true);
    expect(JSON.stringify(h.state)).toContain('?utm_source=mail');
  });

  it('does nothing without a query, without a state, or when nothing matches', () => {
    for (const [old, s] of [
      ['', entry('?a=1')],
      ['?a=1', null],
      ['?b=2', entry('?a=1')],
    ] as const) {
      const h = fake(s);
      let calls = 0;
      h.replaceState = () => void calls++;
      scrubHistoryEntryQuery(old, '', h as unknown as History);
      expect(calls).toBe(0);
    }
  });
});
