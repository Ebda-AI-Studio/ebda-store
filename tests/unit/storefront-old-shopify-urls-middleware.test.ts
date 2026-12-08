/** Old Shopify links are answered by the storefront middleware (no page route): one permanent hop, query and language kept. */
import { describe, it, expect, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '../../apps/web/middleware';

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});
const req = (url: string, host = 'shop.example', method = 'GET') =>
  new NextRequest(url, { method, headers: { host } });
const loc = (res: Response) => res.headers.get('location');

describe('old Shopify links in the storefront middleware', () => {
  it('a collection, the list, a scoped product and a policy answer one 308 on the same host', () => {
    const cases: Array<[string, string]> = [
      ['/collections/tops', '/products?category=tops'],
      ['/collections', '/products'],
      ['/collections/all', '/products'],
      ['/collections/tops/products/item-1', '/products/item-1'],
      ['/policies/refund-policy', '/returns'],
    ];
    for (const [from, to] of cases) {
      const res = middleware(req(`https://shop.example${from}`));
      expect(res.status, from).toBe(308);
      expect(loc(res), from).toBe(`https://shop.example${to}`);
    }
  });
  it('the query is kept and an Arabic handle stays encoded', () => {
    const h = encodeURIComponent('مجموعة');
    const res = middleware(req(`https://shop.example/collections/${h}?utm_source=a`));
    expect(loc(res)).toBe(`https://shop.example/products?category=${h}&utm_source=a`);
  });
  it('an unknown policy name is not redirected (normal 404 path)', () => {
    expect(loc(middleware(req('https://shop.example/policies/nope')))).toBeNull();
  });
  it('only GET and HEAD are redirected', () => {
    expect(
      loc(middleware(req('https://shop.example/collections/tops', 'shop.example', 'POST')))
    ).toBeNull();
  });
  it('keeps the language prefix when the store serves prefixes, and ignores it when it does not', () => {
    process.env.STOREFRONT_LOCALE_PATHS = 'true';
    process.env.STOREFRONT_LOCALE_PATHS_STORES = 'all';
    const on = middleware(req('https://shop.example/ar/collections/tops'));
    expect(on.status).toBe(308);
    expect(loc(on)).toBe('https://shop.example/ar/products?category=tops');
    process.env.STOREFRONT_LOCALE_PATHS = 'false';
    expect(loc(middleware(req('https://shop.example/ar/collections/tops')))).toBeNull();
  });
});
