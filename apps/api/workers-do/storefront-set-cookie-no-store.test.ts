// A proxied first-party storefront response that carries Set-Cookie must be `private, no-store` whatever the API
// sent: a shared cache that stores or replays it would hand one shopper's session cookie to the next (SECURITY,
// store#992 follow-up). The REAL `/api/v1` proxy route runs on workerd against a fake upstream.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../../web/src/app/api/v1/[...path]/route';

const SET = 'token=ACCESS1; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=None';

function upstream(headers: Record<string, string>, cookies: string[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      const h = new Headers({ 'content-type': 'application/json', ...headers });
      for (const c of cookies) h.append('set-cookie', c);
      return new Response('{"success":true}', { headers: h });
    })
  );
}
const call = (path: string) =>
  GET(
    new Request(`https://ameliaaurum.com/api/v1/${path}`, { headers: { host: 'ameliaaurum.com' } }),
    {
      params: Promise.resolve({ path: path.split('/') }),
    }
  );

afterEach(() => vi.unstubAllGlobals());

describe('proxied Set-Cookie is never cacheable', () => {
  it.each([
    ['public max-age', 'public, max-age=3600'],
    ['s-maxage', 's-maxage=600'],
    ['public immutable', 'public, max-age=31536000, immutable'],
  ])('forces private, no-store over an upstream %s', async (_l, cc) => {
    upstream({ 'cache-control': cc }, [SET]);
    const res = await call('auth/me');
    expect(res.headers.getSetCookie().length).toBe(1);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('forces it when the upstream sent no Cache-Control at all', async () => {
    upstream({}, [SET]);
    expect((await call('auth/me')).headers.get('cache-control')).toBe('private, no-store');
  });

  it('does not over-reach: a cookie-less answer keeps the API Cache-Control', async () => {
    upstream({ 'cache-control': 'public, max-age=60' }, []);
    expect((await call('stores/s1/products')).headers.get('cache-control')).toBe(
      'public, max-age=60'
    );
  });
});
