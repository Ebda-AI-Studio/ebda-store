/**
 * RETURNS-LIST-1222: a raw storefront fetch of a shop's `/public/...` address that sends neither the shop id in the
 * path nor the shop header is answered 400 STORE_NOT_RESOLVED in the browser. Use the api client (`lib/api.ts`), or
 * send `X-Store-ID`. An address that needs no shop is listed below with the reason.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fetchesWithoutShop } from '../helpers/shop-selector-scan';

const ROOT = join(__dirname, '../..');
const SRC = join(ROOT, 'apps/web/src');

/** `file address` -> why it is right. */
const ALLOWED: Record<string, string> = {
  'app/unsubscribe/page.tsx campaigns/unsubscribe': 'the signed token names the shop',
  'app/unsubscribe/UnsubscribeClient.tsx campaigns/unsubscribe': 'the signed token names the shop',
  'app/sms-unsubscribe/page.tsx sms-consent/unsubscribe': 'the signed token names the shop',
  'app/sms-unsubscribe/SmsUnsubscribeClient.tsx sms-consent/unsubscribe':
    'the signed token names the shop',
  'app/categories/CategoriesPageBody.tsx categories':
    'sends `headers`, built above with X-Store-ID',
  'app/feeds/products.json/route.ts feed/products.json':
    'sends `feedHeaders`, built above with the shop domain',
};

const sources = (readdirSync(SRC, { recursive: true }) as string[]).filter(
  f => /\.tsx?$/.test(f) && !/\.(test|spec)\./.test(f)
);

describe('every storefront fetch of a shop address says which shop', () => {
  it('catches the call the returns page made, and passes it once the shop is named', () => {
    expect(fetchesWithoutShop('authFetch(`${API_URL}/public/orders`)')).toEqual(['orders']);
    expect(
      fetchesWithoutShop('fetch(`${API_URL}/public/orders`, { headers: { "X-Store-ID": id } })')
    ).toEqual([]);
    expect(fetchesWithoutShop('fetch(`${API_URL}/public/${storeId}/loyalty/info`)')).toEqual([]);
    expect(fetchesWithoutShop("fetch('/api/v1/public/orders')")).toEqual(['orders']);
    // a header on a LATER call does not cover this one
    expect(
      fetchesWithoutShop('fetch(`${API_URL}/public/tags`); fetch(u, { headers: storeHeaders })')
    ).toEqual(['tags']);
  });

  it('none is missing outside the listed reasons, and every listed one still exists', () => {
    const found = sources.flatMap(f =>
      fetchesWithoutShop(readFileSync(join(SRC, f), 'utf8')).map(
        path => `${relative(SRC, join(SRC, f))} ${path}`
      )
    );
    expect(found.filter(k => !(k in ALLOWED))).toEqual([]);
    expect(Object.keys(ALLOWED).filter(k => !found.includes(k))).toEqual([]);
  });
});
