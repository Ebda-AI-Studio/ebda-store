/**
 * No sign-in token travels in a mailed URL's QUERY STRING. A query reaches the server's access log, every analytics
 * pageview and the Referer header of the next click; a #fragment never leaves the browser. The owner (admin) links already
 * carry their code in the fragment; this pins the shopper links (verify, reset, resend) and fails if any mailed
 * verify / reset / invite / set-password link in the API goes back to `?token=` or `?code=`.
 *
 * Out of scope on purpose (not sign-in credentials, they cannot open a session): newsletter / campaign / lifecycle
 * unsubscribe links, review-request links and the website-builder preview link.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('@api/config', () => ({
  config: {
    jwtSecret: 'x',
    encryptionKey: 'test-encryption-key-0123456789abcdef',
    adminUrl: 'https://store.ebda.app',
    webUrl: 'https://store.ebda.app',
    apiUrl: 'https://api.ebda.app',
    nodeEnv: 'test',
  },
}));
const store = vi.hoisted(() => ({
  name: 'Amelia',
  slug: 'amelia',
  domain: 'ameliaaurum.com' as string | null,
  settings: { defaultLanguage: 'en' },
}));
vi.mock('@ebda/database', () => ({
  prisma: {},
  runInTenantContext: (_s: string, fn: () => unknown) => fn(),
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ store: { findUnique: async () => store } }),
}));
const pending = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('../../apps/api/src/cf/bindings', () => ({
  cfWaitUntil: (p: Promise<unknown>) => {
    pending.push(p.catch(() => undefined));
  },
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async () => ({ store: { findUnique: async () => store } }),
}));
vi.mock('../../apps/api/src/services/login-gate', () => ({ loginGate: {} }));
vi.mock('../../apps/api/src/services/session-tokens', () => ({
  signAccessToken: () => 'a',
  signRefreshToken: () => 'r',
  REFRESH_ROW_DAYS: 30,
}));

import { EmailService } from '../../apps/api/src/services/email.service';
import { CustomerAuthFlows } from '../../apps/api/src/services/customer-auth-flows';
import { storefrontAuthLink } from '../../apps/api/src/lib/storefront-auth-link';

const root = join(__dirname, '..', '..');

const sent: Array<{ content: string }> = [];
beforeEach(() => {
  sent.length = 0;
  pending.length = 0;
  vi.spyOn(
    EmailService as unknown as { sendForStore: () => Promise<void> },
    'sendForStore'
  ).mockImplementation((async (_id: string, m: { content: string }) => {
    sent.push(m);
  }) as never);
});

const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
const linkTo = (page: string) => {
  const all = sent.flatMap(m => hrefs(m.content)).filter(h => h.includes(page));
  expect(all.length, `a mailed link to ${page}`).toBeGreaterThan(0);
  return all.map(h => new URL(h.replace(/&amp;/g, '&')));
};
const client = (answer: unknown) => ({ storeId: 's1', call: vi.fn(async () => answer) }) as never;
const USER = { id: 'u1', email: 'a@b.co', firstName: 'Sam', lastName: 'K', language: 'en' };

describe('the shopper mails carry the token in the #fragment', () => {
  it('register: the verify link has no query, and the fragment holds the token', async () => {
    await CustomerAuthFlows.register(client({ created: true, user: USER }), {
      email: 'a@b.co',
      password: 'Abcd123!',
      firstName: 'Sam',
      lastName: 'K',
      language: 'en',
    });
    await Promise.all(pending);
    for (const u of linkTo('/auth/verify-email')) {
      expect(u.search).toBe('');
      expect(u.hash).toMatch(/^#token=s1~[0-9a-f]{64}$/);
    }
  });

  it('resend: the new verify link has no query, and the fragment holds the token', async () => {
    await CustomerAuthFlows.resend(client({ kind: 'issued', user: USER }), 'a@b.co', 'en');
    await Promise.all(pending);
    for (const u of linkTo('/auth/verify-email')) {
      expect(u.search).toBe('');
      expect(u.hash).toMatch(/^#token=s1~[0-9a-f]{64}$/);
    }
  });

  it('forgot password: the reset link has no query, and the fragment holds the token', async () => {
    await CustomerAuthFlows.requestReset(client({ user: USER }), 'a@b.co', undefined, 'en');
    await Promise.all(pending);
    for (const u of linkTo('/auth/reset-password')) {
      expect(u.search).toBe('');
      expect(u.hash).toMatch(/^#token=s1~[0-9a-f]{64}$/);
    }
  });
});

describe('storefrontAuthLink refuses a credential in the query (the one place every storefront mail link is built)', () => {
  const s = { slug: 'amelia', domain: 'ameliaaurum.com' };
  it.each(['token', 'code', 'otp', 'key'])('?%s= is refused, even after another param', k => {
    expect(() => storefrontAuthLink(s, 'en', `/auth/verify-email?${k}=abc`)).toThrow(/fragment/);
    expect(() => storefrontAuthLink(s, 'en', `/auth/x?lang=en&${k}=abc`)).toThrow(/fragment/);
  });
  it('the same value in the fragment is fine, and so is an unrelated query', () => {
    expect(storefrontAuthLink(s, 'en', '/auth/verify-email#token=abc')).toBe(
      'https://ameliaaurum.com/en/auth/verify-email#token=abc'
    );
    expect(storefrontAuthLink(s, 'en', '/products?sort=new')).toBe(
      'https://ameliaaurum.com/en/products?sort=new'
    );
  });
});

describe('no API source builds a mailed sign-in link with the token in the query', () => {
  const walk = (dir: string): string[] =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap(e => {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(rel);
      return /\.tsx?$/.test(e.name) && !/\.(test|spec)\./.test(e.name) ? [rel] : [];
    });
  // a sign-in page path followed (in the same literal) by `?` ... `token=` / `code=` / `otp=`
  const SIGNIN_QUERY =
    /(?:verify-email|reset-password|accept-invite|confirm-email|change-email|set-password|magic-link|passkey)[^`'"\s]*\?[^`'"\s]*\b(?:token|code|otp)=/;
  it('apps/api and apps/accounts', () => {
    const offenders = [...walk('apps/api/src'), ...walk('apps/accounts/src')]
      .filter(f => SIGNIN_QUERY.test(readFileSync(join(root, f), 'utf8')))
      .sort();
    expect(offenders).toEqual([]);
  });
});
