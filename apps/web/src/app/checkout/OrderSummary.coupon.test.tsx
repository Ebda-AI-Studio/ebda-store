// @vitest-environment jsdom
/**
 * a11y re-audit P1-N1 (2026-10-16): a failed coupon printed a plain <p> next to the field: no
 * live region, the field not marked invalid or tied to it, Enter in the field did nothing, and
 * the API's English message showed on the Arabic page. The error is an id'd role=alert the field
 * points at, focus returns to the field, Enter applies, and the copy comes from the error CODE.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { ToastProvider } from '@ebda/ui';

const RAW_COUPON_ERROR = 'Coupon backend diagnostic: expiry check 7319';
const h = vi.hoisted(() => ({
  post: vi.fn(),
  store: {
    store: { id: 's1', slug: 'shop', name: 'Shop', currency: 'EGP', theme: {}, settings: {} },
    layout: null,
    isPlatform: false,
    isLoading: false,
  },
  auth: { user: null, isAuthenticated: false, isLoading: false },
  cart: {
    items: [{ id: 'l1', productId: 'p1', name: 'Shirt', slug: 'shirt', price: 1000, quantity: 1 }],
    bundles: [],
    itemCount: 1,
    subtotal: 1000,
    total: 1000,
    isLoading: false,
    isReady: true,
    priceChanged: false,
    refetchCart: () => {},
    clearCart: () => {},
  },
  language: {
    language: 'ar',
    isRtl: true,
    direction: 'rtl',
    setLanguage: () => {},
    t: (en: string, ar?: string) => ar ?? en,
  },
}));

vi.mock('../../contexts/LanguageContext', async original => ({
  ...(await original<Record<string, unknown>>()),
  useLanguage: () => h.language,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {}, back: () => {} }),
  usePathname: () => '/checkout',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('../../components', () => ({
  MinimalChrome: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ShopChrome: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../components/MarketingPixels', () => ({ trackInitiateCheckout: () => {} }));
vi.mock('../../hooks/useWallet', () => ({
  useWallet: () => ({ wallet: null, isLoading: false, refresh: () => {} }),
}));
vi.mock('../../hooks/useLastListing', () => ({ useLastListing: () => '/products' }));
vi.mock('../../hooks/useTemplateComponents', () => ({
  useTemplateComponents: () => ({ components: null }),
}));
vi.mock('../../hooks/useDeliverySummary', () => ({
  useDeliverySummary: () => ({ summary: null }),
}));
vi.mock('../../hooks/useAutoPromotionPreview', () => ({ useAutoPromotionPreview: () => null }));
vi.mock('../../builder/render/PageDocument', () => ({
  PageMark: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  itemNodes: () => null,
  pageSectionsAround: () => ({ before: [], after: [] }),
  usePageDocument: () => null,
  withPageSettings: (_doc: unknown, layout: unknown) => layout,
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => h.store,
  useStoreUrl: () => (path: string) => path,
  useStoreTemplate: () => null,
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => h.auth }));
vi.mock('../../contexts/CartContext', () => ({ useCart: () => h.cart }));
vi.mock('../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: (feature: string) => feature === 'coupons' }),
}));
vi.mock('../../lib/api', () => ({
  api: {
    get: async () => ({ success: false }),
    quoteOrder: async () => ({ success: false }),
    createOrder: async () => ({ success: false }),
    post: h.post,
  },
}));
vi.mock('../../hooks/useNumerals', () => ({
  useNumerals: () => ({ localize: (v: string | number) => String(v) }),
  useStoreNumerals: () => 'latn',
}));
vi.mock('../../hooks/useLocalePrice', () => ({ useLocalePrice: () => (n: number) => `${n} ج.م` }));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt }: { alt?: string }) => React.createElement('img', { alt }),
}));

import { OrderSummary } from './OrderSummary';
import { couponErrorCopy } from '../../lib/coupon-errors';
import CartClient from '../cart/CartClient';
import CheckoutClient from './CheckoutClient';

afterEach(cleanup);

const base = {
  items: [] as never,
  subtotal: 100,
  discount: 0,
  shipping: 0,
  tax: 0,
  taxRatePercent: 0,
  taxIncludedInPrice: false,
  total: 100,
  freeShipping: false,
  couponCode: 'NOPE',
  onCouponCodeChange: () => {},
  appliedCoupon: null,
  onApplyCoupon: () => {},
  onRemoveCoupon: () => {},
  couponError: '',
};

describe('failed coupon (P1-N1)', () => {
  it('the error is an alert the field points at, and the field is invalid', () => {
    const { getByRole, getByLabelText } = render(
      <OrderSummary {...base} couponError="الكود ده مش صالح." />
    );
    const alert = getByRole('alert');
    const field = getByLabelText('كود الخصم') as HTMLInputElement;
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toBe(alert.id);
    expect(alert.id).not.toBe('');
  });
  it('focus returns to the field when an error arrives', () => {
    const { rerender, getByLabelText } = render(<OrderSummary {...base} />);
    rerender(<OrderSummary {...base} couponError="الكود ده مش صالح." />);
    expect(document.activeElement).toBe(getByLabelText('كود الخصم'));
  });
  it('Enter in the field applies the code', () => {
    const onApplyCoupon = vi.fn();
    const { getByLabelText } = render(<OrderSummary {...base} onApplyCoupon={onApplyCoupon} />);
    fireEvent.keyDown(getByLabelText('كود الخصم'), { key: 'Enter' });
    expect(onApplyCoupon).toHaveBeenCalledTimes(1);
  });
  it('the copy comes from the error code, in the page language, never the API message', () => {
    const t = (_en: string, ar: string) => ar;
    expect(couponErrorCopy('INVALID_COUPON', t)).toBe('الكود ده مش صالح.');
    expect(couponErrorCopy('COUPON_EXPIRED', t)).toMatch(/انتهى/);
    expect(couponErrorCopy(undefined, (en: string) => en)).toBe("This code isn't valid.");
  });
});

describe('coupon refusal in the Arabic shopper UI', () => {
  const validatePath = '/stores/public/s1/coupons/validate';

  beforeEach(() => {
    h.post
      .mockReset()
      .mockImplementation(async (path: string) =>
        path === validatePath
          ? { success: false, error: { code: 'COUPON_EXPIRED', message: RAW_COUPON_ERROR } }
          : { success: false }
      );
    const storage = () => {
      const values = new Map<string, string>();
      return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key),
      };
    };
    vi.stubGlobal('localStorage', storage());
    vi.stubGlobal('sessionStorage', storage());
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  // The cart announces this via an info toast (status); checkout uses an inline alert.
  it.each([
    { name: 'cart', Page: CartClient, role: 'status' },
    { name: 'checkout', Page: CheckoutClient, role: 'alert' },
  ])(
    '$name announces the expiry copy without displaying the raw API message',
    async ({ Page, role }) => {
      const view = render(
        <ToastProvider>
          <Page />
        </ToastProvider>
      );
      const field = await view.findByLabelText('كود الخصم');
      expect(view.queryByText('الكود ده انتهى.')).toBeNull();
      fireEvent.change(field, { target: { value: 'SAVE10' } });
      fireEvent.click(view.getByRole('button', { name: 'تطبيق' }));

      await waitFor(() => {
        const message = view.getByText('الكود ده انتهى.');
        expect(view.getAllByRole(role).some(notice => notice.contains(message))).toBe(true);
      });
      const validations = h.post.mock.calls.filter(([path]) => path === validatePath);
      expect(validations).toEqual([[validatePath, expect.objectContaining({ code: 'SAVE10' })]]);
      expect(view.baseElement.textContent).not.toContain(RAW_COUPON_ERROR);
    }
  );
});

describe('removing an applied coupon', () => {
  it('the button has a name and a 44 px tap area', () => {
    const onRemoveCoupon = vi.fn();
    const { getByRole } = render(
      <OrderSummary
        {...base}
        appliedCoupon={{ code: 'SAVE10', type: 'percentage', value: 10 } as never}
        onRemoveCoupon={onRemoveCoupon}
      />
    );
    const button = getByRole('button', { name: 'إزالة كود الخصم' });
    // jsdom has no layout: the size is held by the classes (h-11 w-11 = 44 px).
    expect(button.className).toMatch(/\bh-11\b/);
    expect(button.className).toMatch(/\bw-11\b/);
    fireEvent.click(button);
    expect(onRemoveCoupon).toHaveBeenCalledTimes(1);
  });
});

describe('applied coupon in Arabic', () => {
  // jsdom lays out no text: what keeps "SAVE10" and "10%" from reading "SAVE1010%" is that each is its own <bdi>.
  const applied = (coupon: Record<string, unknown>) =>
    render(<OrderSummary {...base} appliedCoupon={coupon as never} />).container;
  const isolated = (box: HTMLElement) => [...box.querySelectorAll('[data-zone="cta"] bdi')];

  it('the code and the percentage are isolated from each other', () => {
    const parts = isolated(applied({ code: 'SAVE10', type: 'percentage', value: 10 }));
    expect(parts.map(p => p.textContent)).toEqual(['SAVE10', '10%']);
    expect(parts[1]!.getAttribute('dir')).toBe('ltr');
  });
  it('a fixed amount is isolated and keeps its own currency order', () => {
    const parts = isolated(applied({ code: 'SAVE55', type: 'fixed', value: 55 }));
    expect(parts.map(p => p.textContent)).toEqual(['SAVE55', '55 ج.م']);
    expect(parts[1]!.getAttribute('dir')).toBeNull();
  });
});

describe('shipping line (QA-C3/C4)', () => {
  const ship = (over: Record<string, unknown>) =>
    render(React.createElement(OrderSummary, { ...base, ...over } as never)).container
      .textContent ?? '';
  it('never says free when the store has no delivery rates', () => {
    const text = ship({ shippingToConfirm: true, shippingAreaChosen: true });
    expect(text).toContain('بيتحدد مع المتجر');
    expect(text).not.toContain('Free');
  });
  it('updates from "pick an area" once an area is chosen and the fee is 0', () => {
    expect(ship({ shippingAreaChosen: false })).toContain('اختار المنطقة');
    cleanup();
    expect(ship({ shippingAreaChosen: true })).not.toContain('اختار المنطقة');
  });
});
