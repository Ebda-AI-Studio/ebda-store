import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = new Map<string, string>();
let store: Record<string, unknown> = {};
let locale: 'ar' | 'en' = 'en';
vi.mock('next/headers', () => ({
  headers: async () => ({ get: (k: string) => h.get(k) ?? null }),
}));
vi.mock('../lib/store-resolver', () => ({ getStore: async () => store }));
vi.mock('../lib/seo/resolve-locale', () => ({ resolveStorefrontLocale: async () => locale }));
vi.mock('../components/UnknownHostNotFound', () => ({ UnknownHostNotFound: () => null }));
vi.mock('../components/StoreNotFound', () => ({ StoreNotFound: () => null }));
vi.mock('./products/[slug]/WholesaleProductFallback', () => ({ default: () => null }));

import { generateMetadata } from './not-found';

describe('shop 404 title (3338)', () => {
  beforeEach(() => {
    h.clear();
    h.set('x-store-domain', 'ameliaaurum.com');
    store = { id: 's1', name: 'Amelia Aurum', nameAr: 'أميليا أوروم', settings: {} };
  });
  it('en: «Page not found · <shop>», absolute (no layout template)', async () => {
    locale = 'en';
    expect(((await generateMetadata()).title as { absolute: string }).absolute).toBe(
      'Page not found · Amelia Aurum'
    );
  });
  it('ar: the Arabic phrase and the Arabic shop name', async () => {
    locale = 'ar';
    expect(((await generateMetadata()).title as { absolute: string }).absolute).toBe(
      'الصفحة مش موجودة · أميليا أوروم'
    );
  });
});
