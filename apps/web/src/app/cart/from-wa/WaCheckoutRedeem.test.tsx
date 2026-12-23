// @vitest-environment jsdom
/** The checkout link page: Arabic waiting text, a message for a refused link, and no wait for the first cart read (live test 2026-12-07). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  isReady: false,
  local: false,
  post: vi.fn(),
  refetch: vi.fn(async () => undefined),
  toast: vi.fn(),
  router: { replace: vi.fn(), prefetch: vi.fn() },
  params: new URLSearchParams('t=T.S'),
  url: (p: string) => p,
  t: (_en: string, ar: string) => ar,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => h.router,
  useSearchParams: () => h.params,
}));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ addToast: h.toast }) }));
vi.mock('../../../contexts/CartContext', () => ({
  hasLocalCart: () => h.local,
  useCart: () => ({ isReady: h.isReady, refetchCart: h.refetch }),
}));
vi.mock('../../../contexts/LanguageContext', () => ({ useLanguage: () => ({ t: h.t }) }));
vi.mock('../../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's1' } }),
  useStoreUrl: () => h.url,
}));
vi.mock('../../../lib/api', () => ({ api: { post: h.post } }));
import WaCheckoutRedeem from './WaCheckoutRedeem';

const open = async (isReady: boolean) => {
  h.isReady = isReady;
  const view = render(<WaCheckoutRedeem />);
  await act(async () => undefined);
  return async (ready: boolean) => {
    h.isReady = ready;
    view.rerender(<WaCheckoutRedeem />);
    await act(async () => undefined);
  };
};

beforeEach(() => {
  vi.clearAllMocks();
  h.local = false;
  h.post.mockResolvedValue({ success: true, data: { added: 1, unavailable: 0 } });
});
afterEach(cleanup);

describe('/cart/from-wa', () => {
  it('a new guest: the lines are added while the cart is still being read; the cart is read again after both', async () => {
    const ready = await open(false);
    expect(h.post).toHaveBeenCalledWith('/public/cart/from-wa', { token: 'T.S' });
    expect(h.router.prefetch).toHaveBeenCalledWith('/cart');
    expect(h.refetch).not.toHaveBeenCalled();
    expect(h.router.replace).not.toHaveBeenCalled();
    await ready(true);
    expect(h.refetch).toHaveBeenCalledTimes(1);
    expect(h.router.replace).toHaveBeenCalledWith('/cart');
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('a browser with its own unsent lines waits until they are sent', async () => {
    h.local = true;
    const ready = await open(false);
    expect(h.post).not.toHaveBeenCalled();
    await ready(true);
    expect(h.post).toHaveBeenCalledTimes(1);
  });

  it('the waiting text is Arabic on an Arabic store', async () => {
    await open(false);
    expect(screen.getByRole('status').textContent).toBe('بنجهّز السلة بتاعتك');
  });

  it.each([
    ['CART_LINK_INVALID', 'اللينك ده مبقاش شغال'],
    ['TEMPORARY_ERROR', 'معرفناش نضيف المنتجات'],
  ])('%s: the shopper lands on the cart and is told why', async (code, title) => {
    h.post.mockResolvedValue({ success: false, error: { code, message: 'x' } });
    await open(true);
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', title }));
    expect(h.router.replace).toHaveBeenCalledWith('/cart');
  });

  it('names the product that only needs personal text, and says so instead of "not available"', async () => {
    const personalise = [{ name: 'Engraved', nameAr: 'محفور' }];
    h.post.mockResolvedValue({ success: true, data: { added: 1, unavailable: 1, personalise } });
    await open(true);
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'اكتب التخصيص الأول', message: 'محفور' })
    );
  });

  it('names a product once when two of its sizes wait for text', async () => {
    const one = { name: 'Engraved', nameAr: 'محفور' };
    h.post.mockResolvedValue({
      success: true,
      data: { added: 0, unavailable: 2, personalise: [one, one] },
    });
    await open(true);
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ message: 'محفور' }));
  });

  it('keeps the general notice when something else is missing too', async () => {
    const personalise = [{ name: 'Engraved', nameAr: null }];
    h.post.mockResolvedValue({ success: true, data: { added: 0, unavailable: 2, personalise } });
    await open(true);
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'في منتجات مش متاحة دلوقتي' })
    );
  });

  it('says when some products are gone', async () => {
    h.post.mockResolvedValue({ success: true, data: { added: 1, unavailable: 1 } });
    await open(true);
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
  });

  it('names the sold-out product that was not added', async () => {
    const unavailableNames = [{ name: 'Earrings', nameAr: 'حلق' }];
    h.post.mockResolvedValue({
      success: true,
      data: { added: 1, unavailable: 1, unavailableNames },
    });
    await open(true);
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'warning',
        title: 'في منتجات مش متاحة دلوقتي',
        message: 'اللي متضافش للسلة: حلق. راجع السلة قبل ما تطلب.',
      })
    );
  });

  it('a product with no name to give gets the plain sentence', async () => {
    const unavailableNames = [{ name: 'Earrings', nameAr: 'حلق' }];
    h.post.mockResolvedValue({
      success: true,
      data: { added: 0, unavailable: 2, unavailableNames },
    });
    await open(true);
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'راجع السلة قبل ما تطلب.' })
    );
  });
});
