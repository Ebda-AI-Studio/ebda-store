/**
 * CLOSED-SHOP-OWNER-PREVIEW-1 review (#1457): the editor canvas token rides in the storefront PAGE address
 * (`?_preview=…&_builder=<token>`) and, server-side, in the `x-builder-preview-token` request header. It opens a CLOSED
 * shop's catalogue to its owner, so it is a credential: it never reaches Sentry (events, breadcrumbs, spans, transaction
 * names, recorded headers), PostHog, or an ad pixel (Meta / Google / TikTok read the page URL themselves, so they stay off).
 * `_layoutDraft` (the layout-draft token, same shape) gets the same treatment.
 *
 * Mutation-proof: drop `_builder` from PREVIEW_CREDENTIAL_PARAMS, or the header branch in the walk -> a test reddens.
 */
import { describe, it, expect } from 'vitest';
import {
  redactUrlSecrets,
  scrubPostHogCapture,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  urlCarriesSensitiveQuery,
} from '../utils/sentry-url-scrub';
import { pixelQuerySensitive } from '../tracking/browser';

const TOKEN = 'Zk3vQp9_secretCanvasToken-abcdef12';
const PAGE = `https://closed-shop.ebda.app/products?_preview=3&_builder=${TOKEN}&_retry=1`;

describe('the editor canvas token never leaves in clear', () => {
  it('Sentry event: request url, query_string (string, pairs, object), transaction, breadcrumbs, spans, extra', () => {
    const out = scrubSentryEvent({
      transaction: `GET /products?_preview=3&_builder=${TOKEN}`,
      request: { url: PAGE, query_string: `_preview=3&_builder=${TOKEN}` },
      breadcrumbs: [
        { category: 'navigation', data: { from: '/', to: `/?_preview=1&_builder=${TOKEN}` } },
        { category: 'fetch', data: { url: PAGE, method: 'GET' } },
        { category: 'console', message: `render ${PAGE}` },
      ],
      spans: [{ description: `GET ${PAGE}`, data: { 'url.full': PAGE } }],
      extra: { pairs: [['_builder', TOKEN]], qs: { query_string: { _builder: TOKEN } } },
    });
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(out.request.url).toContain('_builder=[Filtered]');
    expect(out.request.url).toContain('_preview=3'); // the rest stays readable
  });

  it('Sentry breadcrumb (fetch / navigation)', () => {
    const b = scrubSentryBreadcrumb({ category: 'fetch', data: { url: PAGE } });
    expect(JSON.stringify(b)).not.toContain(TOKEN);
  });

  it('the forwarded request header, any case, wherever a header map is recorded', () => {
    const out = scrubSentryEvent({
      request: {
        url: 'https://closed-shop.ebda.app/',
        headers: { 'X-Builder-Preview-Token': TOKEN, accept: 'text/html' },
      },
      extra: { headers: { 'x-builder-preview-token': TOKEN } },
    });
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(out.request.headers.accept).toBe('text/html');
  });

  it('PostHog: $current_url, $referrer, initial URL and $elements_chain', () => {
    const out = scrubPostHogCapture({
      event: '$pageview',
      properties: {
        $current_url: PAGE,
        $referrer: PAGE,
        $elements_chain: `a:attr__href="/products?_builder=${TOKEN}"nth-child="1"`,
      },
      $set_once: { $initial_current_url: PAGE },
    })!;
    expect(JSON.stringify(out)).not.toContain(TOKEN);
  });

  it('free text / log lines', () => {
    expect(redactUrlSecrets(`GET ${PAGE} 200`)).not.toContain(TOKEN);
  });

  it('ad pixels stay off a canvas page (Meta / Google / TikTok read the page URL themselves)', () => {
    expect(urlCarriesSensitiveQuery(`?_preview=1&_builder=${TOKEN}`)).toBe(true);
    expect(urlCarriesSensitiveQuery(new URLSearchParams(`_builder=${TOKEN}`))).toBe(true);
    expect(urlCarriesSensitiveQuery(`?_layoutDraft=${TOKEN}`)).toBe(true);
    expect(pixelQuerySensitive(`?_preview=1&_builder=${TOKEN}`)).toBe(true);
    // an ordinary shop page is unaffected
    expect(urlCarriesSensitiveQuery('?page=2&sort=newest')).toBe(false);
  });

  it('the layout-draft token is scrubbed the same way', () => {
    const out = scrubSentryEvent({ request: { url: `https://s.ebda.app/?_layoutDraft=${TOKEN}` } });
    expect(JSON.stringify(out)).not.toContain(TOKEN);
  });
});
