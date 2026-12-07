import { describe, it, expect } from 'vitest';
import {
  redactUrlSecrets,
  scrubPostHogCapture,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
} from '../index';

// Made-up value shaped like a bot credential; not a real token.
const FAKE_ID = '123456789';
const FAKE_SECRET = 'FAKEsecretFAKEsecretFAKEsecret_-x1';
const FAKE_BOT = `bot${FAKE_ID}:${FAKE_SECRET}`;
const TG_URL = `https://api.telegram.org/${FAKE_BOT}/sendMessage`;

describe('redactUrlSecrets', () => {
  it('hides a Telegram bot path token, keeps host and method', () => {
    const out = redactUrlSecrets(TG_URL);
    expect(out).toBe('https://api.telegram.org/bot[Filtered]/sendMessage');
    expect(out).not.toContain(FAKE_SECRET);
  });

  it('hides it inside an error message and a /file/ download URL', () => {
    expect(redactUrlSecrets(`fetch failed for ${TG_URL}: ECONNRESET`)).not.toContain(FAKE_SECRET);
    expect(redactUrlSecrets(`https://api.telegram.org/file/${FAKE_BOT}/photos/a.jpg`)).toBe(
      'https://api.telegram.org/file/bot[Filtered]/photos/a.jpg'
    );
  });

  it('hides signed-URL parts, keeps the readable ones', () => {
    const url =
      'https://b.r2.cloudflarestorage.com/o.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAFAKE%2F20261207%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261207T000000Z&X-Amz-Expires=300&X-Amz-SignedHeaders=host&X-Amz-Signature=deadbeef1234&X-Amz-Security-Token=fakesession';
    const out = redactUrlSecrets(url);
    expect(out).toContain('X-Amz-Signature=[Filtered]');
    expect(out).toContain('X-Amz-Credential=[Filtered]');
    expect(out).toContain('X-Amz-Security-Token=[Filtered]');
    expect(out).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(out).toContain('X-Amz-Expires=300');
    expect(out).not.toMatch(/deadbeef|AKIAFAKE|fakesession/);
  });

  it.each([
    ['/x?api_key=abc&page=2', '/x?api_key=[Filtered]&page=2'],
    ['/x?apiKey=abc', '/x?apiKey=[Filtered]'],
    ['/x?access_token=abc', '/x?access_token=[Filtered]'],
    ['/x?client_secret=abc', '/x?client_secret=[Filtered]'],
    ['/x?key=abc', '/x?key=[Filtered]'],
    ['/x?sig=abc&sv=1', '/x?sig=[Filtered]&sv=1'],
  ])('generic secret param %s', (input, out) => expect(redactUrlSecrets(input)).toBe(out));

  it('leaves ordinary URLs alone', () => {
    for (const keep of [
      'https://api.ebda.app/api/v1/public/products?page=2&sort=newest',
      '/x?monkey=1&keyboard=2&turkey=3',
      'https://api.telegram.org/bot/sendMessage',
      'bot12:short',
    ]) {
      expect(redactUrlSecrets(keep)).toBe(keep);
    }
  });
});

describe('the Sentry / PostHog hooks the apps already call', () => {
  it('breadcrumb: a fetch breadcrumb never carries the bot token (the EBDA-API-25 shape)', () => {
    const crumb = {
      category: 'fetch',
      type: 'http',
      data: { url: TG_URL, method: 'POST', status_code: 200 },
    };
    const out = scrubSentryBreadcrumb(crumb);
    expect(JSON.stringify(out)).not.toContain(FAKE_SECRET);
    expect(out.data.url).toBe('https://api.telegram.org/bot[Filtered]/sendMessage');
    expect(out.data.method).toBe('POST');
  });

  it('event: error message, exception value, breadcrumbs, spans and request url are clean', () => {
    const event = {
      message: `send failed ${TG_URL}`,
      exception: { values: [{ type: 'TypeError', value: `fetch ${TG_URL} failed` }] },
      breadcrumbs: [{ category: 'fetch', data: { url: TG_URL } }],
      spans: [{ description: `POST ${TG_URL}`, data: { 'http.url': TG_URL, 'url.full': TG_URL } }],
      request: {
        url: 'https://x.ebda.app/r?X-Amz-Signature=deadbeef',
        query_string: { token: 'abc', page: '1' },
      },
    };
    const out = scrubSentryEvent(event);
    const json = JSON.stringify(out);
    expect(json).not.toContain(FAKE_SECRET);
    expect(json).not.toContain('deadbeef');
    expect(out.request.query_string).toEqual({ token: '[Filtered]', page: '1' });
  });

  it('transaction (beforeSendTransaction uses the same hook): span urls are clean', () => {
    const tx = { type: 'transaction', spans: [{ data: { 'http.url': TG_URL } }] };
    expect(JSON.stringify(scrubSentryEvent(tx))).not.toContain(FAKE_SECRET);
  });

  it('a frozen event is legal input and is not mutated', () => {
    const crumb = Object.freeze({ data: Object.freeze({ url: TG_URL }) });
    const out = scrubSentryBreadcrumb(crumb);
    expect(crumb.data.url).toBe(TG_URL);
    expect(out.data.url).not.toContain(FAKE_SECRET);
  });

  it('still applies the foundation scrub (search term value)', () => {
    const out = scrubSentryBreadcrumb({ data: { url: `/s?q=01012345678&${FAKE_BOT}=1` } });
    expect(out.data.url).toContain('q=[Filtered]');
  });

  it('posthog capture is clean too', () => {
    const out = scrubPostHogCapture({ properties: { $current_url: `${TG_URL}?token=abc` } });
    expect(JSON.stringify(out)).not.toMatch(new RegExp(`${FAKE_SECRET}|token=abc`));
  });
});

describe('shared references, cycles and depth fail closed', () => {
  it('one object referenced twice is scrubbed on BOTH references', () => {
    const shared = { url: TG_URL };
    const out = scrubSentryEvent({
      breadcrumbs: [{ data: shared }],
      contexts: { fetch: shared },
    });
    expect(JSON.stringify(out)).not.toContain(FAKE_SECRET);
  });

  it('a cycle terminates and leaks nothing', () => {
    const a: Record<string, unknown> = { url: TG_URL };
    a.self = a;
    const out = scrubSentryBreadcrumb({ data: a }) as { data: Record<string, unknown> };
    expect(out.data.self).toBe(out.data);
    expect(out.data.url).toBe('https://api.telegram.org/bot[Filtered]/sendMessage');
    expect(JSON.stringify(out, (_k, v) => (v === out.data ? '[cycle]' : v))).not.toContain(
      FAKE_SECRET
    );
  });

  it('a secret deeper than the walk limit is not sent raw', () => {
    let deep: Record<string, unknown> = { url: TG_URL };
    for (let i = 0; i < 40; i++) deep = { next: deep };
    const out = scrubSentryEvent({ extra: deep });
    expect(JSON.stringify(out)).not.toContain(FAKE_SECRET);
  });

  it('a string at any depth is still scrubbed', () => {
    let deep: unknown = TG_URL;
    for (let i = 0; i < 40; i++) deep = [deep];
    expect(JSON.stringify(scrubSentryEvent({ extra: deep }))).not.toContain(FAKE_SECRET);
  });
});
