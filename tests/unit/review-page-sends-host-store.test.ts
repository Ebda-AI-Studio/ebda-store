/**
 * The review page and form name the store of the host they were opened on (X-Store-ID). The API is strict: it takes the store from
 * the request and never guesses it from the order id, so a page that sends no store never loads. A host without a store gets the
 * normal not-found page. Covers a custom domain and a <slug>.myebda.com host (the resolver's answer differs only in `domain`).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { rawFetchCalls } from '../helpers/storefront-fetch-calls';

const getStoreOrNotFound = vi.fn();
vi.mock('@web/lib/store-resolver', () => ({ getStoreOrNotFound: () => getStoreOrNotFound() }));
vi.mock('@/lib/seo/localized-metadata', () => ({ localizedMetadata: async () => ({}) }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

const ORIGINAL_FETCH = globalThis.fetch;
const ORDER = '3f0c0000-0000-4000-8000-000000000001';
const PRODUCT = '3f0c0000-0000-4000-8000-000000000002';
const props = {
  params: Promise.resolve({ orderId: ORDER, productId: PRODUCT }),
  searchParams: Promise.resolve({ token: 'a'.repeat(64) }),
};

let sent: Array<{ url: string; headers: Record<string, string> }>;
beforeEach(() => {
  sent = [];
  getStoreOrNotFound.mockReset();
  globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    sent.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    return {
      ok: true,
      json: async () => ({
        ok: true,
        product: { id: PRODUCT, name: 'Shirt', storeId: 'store-1' },
        store: { name: 'Shop', slug: 'shop' },
      }),
    } as unknown as Response;
  }) as never;
});
afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
});

describe('review page (server)', () => {
  it.each([
    ['custom domain', 'shop.example'],
    ['<slug>.myebda.com', 'amelia.myebda.com'],
  ])('sends the host store on %s and hands it to the form', async (_n, domain) => {
    getStoreOrNotFound.mockResolvedValue({ id: 'store-1', domain });
    const { default: ReviewPage } = await import('@web/app/review/[orderId]/[productId]/page');
    const el = (await ReviewPage(props)) as { props: { hostStoreId: string } };
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toContain('/public/reviews/can-submit');
    expect(sent[0].headers['X-Store-ID']).toBe('store-1');
    expect(sent[0].headers['x-store-domain']).toBe(domain);
    expect(el.props.hostStoreId).toBe('store-1');
  });

  it('a host without a store shows the normal not-found page and asks the API nothing', async () => {
    getStoreOrNotFound.mockRejectedValue(new Error('NEXT_NOT_FOUND'));
    const { default: ReviewPage } = await import('@web/app/review/[orderId]/[productId]/page');
    await expect(ReviewPage(props)).rejects.toThrow('NEXT_NOT_FOUND');
    expect(sent).toHaveLength(0);
  });
});

describe('review form (browser)', () => {
  it('the submit call carries X-Store-ID, without cookies', () => {
    const call = rawFetchCalls().find(
      c => c.file.includes('review/') && c.file.endsWith('ReviewForm.tsx')
    );
    expect(call?.text).toMatch(/['"]X-Store-ID['"]\s*:\s*hostStoreId/);
    expect(call?.omitsCookies).toBe(true);
  });
});
