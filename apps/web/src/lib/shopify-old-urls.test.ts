import { describe, expect, it } from 'vitest';
import { oldShopifyRedirect } from './shopify-old-urls';

const to = (p: string, s = '') => oldShopifyRedirect(p, s)?.location ?? null;

describe('old Shopify storefront URLs', () => {
  it('a collection goes to its category by the same handle, Arabic handles stay encoded', () => {
    expect(to('/collections/tops')).toBe('/products?category=tops');
    expect(to('/collections/tops/')).toBe('/products?category=tops');
    expect(to(`/collections/${encodeURIComponent('مجموعة')}`)).toBe(
      `/products?category=${encodeURIComponent('مجموعة')}`
    );
  });
  it('the list and the built-in "all" and "frontpage" collections mean the whole catalogue', () => {
    expect(to('/collections')).toBe('/products');
    expect(to('/collections/all')).toBe('/products');
    expect(to('/collections/frontpage')).toBe('/products');
  });
  it('a collection-scoped product link lands on the product', () => {
    expect(to('/collections/tops/products/item-1')).toBe('/products/item-1');
    expect(to(`/collections/tops/products/${encodeURIComponent('منتج')}`)).toBe(
      `/products/${encodeURIComponent('منتج')}`
    );
  });
  it('policies map to the matching page; anything else has no target', () => {
    expect(to('/policies/refund-policy')).toBe('/returns');
    expect(to('/policies/privacy-policy')).toBe('/privacy');
    expect(to('/policies/terms-of-service')).toBe('/terms');
    expect(to('/policies/shipping-policy')).toBe('/shipping');
    expect(to('/policies/contact-information')).toBe('/contact');
    expect(to('/policies/constructor')).toBeNull();
    expect(to('/policies/nope')).toBeNull();
    expect(to('/policies')).toBeNull();
    expect(to('/policies/refund-policy/products/x')).toBeNull();
  });
  it('the query is kept, and the language prefix is reported for the caller', () => {
    expect(to('/collections/tops', '?utm_source=a')).toBe('/products?category=tops&utm_source=a');
    expect(to('/collections', '?page=2')).toBe('/products?page=2');
    expect(oldShopifyRedirect('/ar/collections/tops', '')?.locale).toBe('ar');
    expect(oldShopifyRedirect('/en/policies/refund-policy', '')).toEqual({
      location: '/returns',
      locale: 'en',
    });
    expect(oldShopifyRedirect('/collections', '')?.locale).toBeNull();
  });
  it('only exact old paths match: other paths, bad encoding and separators fall through', () => {
    expect(to('/products')).toBeNull();
    expect(to('/collectionsx')).toBeNull();
    expect(to('/collections/a/b')).toBeNull();
    expect(to('/collections/%E0%A4%A')).toBeNull();
    expect(to('/collections/..%2Fevil')).toBeNull();
    expect(to('/collections/%2F%2Fevil.com')).toBeNull();
    expect(to('/pages/collections')).toBeNull();
  });
});
