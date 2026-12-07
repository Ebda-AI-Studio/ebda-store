import { describe, expect, it } from 'vitest';
import { collectionTarget, policyTarget, productTarget } from './shopify-old-urls';

describe('old Shopify storefront URLs', () => {
  it('a collection goes to its category (resolved slug first, else the same handle), Arabic handles encoded', () => {
    expect(collectionTarget('tops', null)).toBe('/products?category=tops');
    expect(collectionTarget('tops', 'tops-2')).toBe('/products?category=tops-2');
    expect(collectionTarget('مجموعة', null)).toBe(
      `/products?category=${encodeURIComponent('مجموعة')}`
    );
  });
  it('the built-in "all" and "frontpage" collections mean the whole catalogue', () => {
    expect(collectionTarget('all', null)).toBe('/products');
    expect(collectionTarget('frontpage', 'x')).toBe('/products');
  });
  it('a collection-scoped product link lands on the product', () => {
    expect(productTarget('item-1', null)).toBe('/products/item-1');
    expect(productTarget('item-1', 'item-1-2')).toBe('/products/item-1-2');
  });
  it('policies map to the matching page; anything else has no target', () => {
    expect(policyTarget('refund-policy')).toBe('/returns');
    expect(policyTarget('privacy-policy')).toBe('/privacy');
    expect(policyTarget('terms-of-service')).toBe('/terms');
    expect(policyTarget('shipping-policy')).toBe('/shipping');
    expect(policyTarget('contact-information')).toBe('/contact');
    expect(policyTarget('constructor')).toBeNull();
    expect(policyTarget('nope')).toBeNull();
  });
});
