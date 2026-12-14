// @vitest-environment jsdom
/**
 * The server's delivery answer in the shopper's words: the line on the product page, the cart row, and the shipping page of a shop
 * that uses area prices (it used to say "contact us" for every such shop, because only zones were read).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const { h } = vi.hoisted(() => ({
  h: { lang: 'en' as 'en' | 'ar', get: vi.fn(), zones: [] as unknown[] },
}));
vi.mock('@/lib/api', () => ({ api: { get: h.get }, API_URL: 'https://api.test' }));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: h.lang,
    t: (en: string, ar: string) => (h.lang === 'ar' ? ar : en),
  }),
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1', settings: { deliveryDays: { min: 2, max: 4 } } } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../hooks/useLocalePrice', () => ({
  useLocalePrice: () => (n: number) => `EGP ${n / 100}`,
}));
vi.mock('../../hooks/useShippingZones', () => ({
  useShippingZones: () => ({ zones: h.zones, isLoading: false, fetchError: false }),
}));
vi.mock('../../components', () => ({
  ShopChrome: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../components/StoreLink', () => ({
  default: (p: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...p} />,
}));

import ShippingClient from './ShippingClient';
import { deliveryDaysRule } from '../../lib/delivery-estimate';
import { DeliveryPriceLine } from '../../components/commerce/DeliveryPriceLine';
import {
  cartAddableDeliveryFee,
  cartDeliveryText,
  missingForFreeText,
  productDeliveryText,
  type DeliverySummary,
} from '../../lib/delivery-price';

const fmt = (n: number) => `EGP ${n / 100}`;
const base: DeliverySummary = {
  state: 'one',
  everywhere: true,
  governorate: null,
  minFee: 5000,
  maxFee: 5000,
  freeOver: null,
};
const unset: DeliverySummary = { ...base, state: 'unset', minFee: 0, maxFee: 0 };
const range: DeliverySummary = { ...base, state: 'range', maxFee: 9000 };
const answer = (data: unknown) => h.get.mockResolvedValue({ success: true, data });

beforeEach(() => {
  h.lang = 'en';
  h.zones = [];
  h.get.mockReset();
  window.sessionStorage.clear();
});
afterEach(cleanup);

describe('the words', () => {
  it('a shop without a price is never called free, in both languages', () => {
    for (const lang of ['en', 'ar'] as const) {
      const texts = [productDeliveryText(unset, lang, fmt), cartDeliveryText(unset, lang, fmt)];
      for (const text of texts) expect(text).not.toMatch(/free|مجاني/i);
    }
  });

  it('one price, a range, and how much is missing for free delivery', () => {
    expect(productDeliveryText(base, 'en', fmt)).toBe('Delivery EGP 50');
    expect(productDeliveryText(range, 'ar', fmt)).toBe('التوصيل من EGP 50 إلى EGP 90');
    const over = { ...base, freeOver: { amount: 60_000, missing: 20_000 } };
    expect(productDeliveryText(over, 'en', fmt)).toBe(
      'Delivery EGP 50. Free on orders of EGP 600 or more'
    );
    expect(missingForFreeText(over, 'en', fmt)).toBe('Add EGP 200 more and delivery is free.');
    expect(missingForFreeText(base, 'en', fmt)).toBeNull();
  });

  it('VAT on top: the cart row is what delivery adds to the order, and says that VAT is in it', () => {
    const vat = { ...base, withVat: { min: 5700, max: 5700 } };
    expect(cartDeliveryText(vat, 'en', fmt)).toBe('EGP 57 incl. VAT');
    expect(cartDeliveryText(vat, 'ar', fmt)).toBe('EGP 57 شامل الضريبة');
    const far = { ...range, withVat: { min: 5700, max: 10_300 } };
    expect(cartDeliveryText(far, 'en', fmt)).toBe('EGP 57 to EGP 103 incl. VAT');
    expect(cartDeliveryText(base, 'en', fmt)).toBe('EGP 50');
  });

  it('free only for some areas says so', () => {
    const some = { ...base, state: 'free' as const, minFee: 0, maxFee: 0, everywhere: false };
    expect(productDeliveryText(some, 'en', fmt)).toContain('areas this store serves');
  });
});

describe('the product page line', () => {
  it('asks for the place this browser gave the checkout', async () => {
    window.sessionStorage.setItem(
      'force-checkout-form-store-1',
      JSON.stringify({ governorate: 'Cairo', area: 'Maadi' })
    );
    answer({ ...base, governorate: { en: 'Cairo', ar: 'القاهرة' } });
    render(<DeliveryPriceLine />);
    expect(await screen.findByText('Delivery to Cairo: EGP 50')).toBeTruthy();
    expect(h.get.mock.calls[0]?.[0]).toContain('governorate=Cairo&area=Maadi');
  });

  it('a failed answer points to the checkout, never to free delivery', async () => {
    h.get.mockRejectedValue(new Error('offline'));
    render(<DeliveryPriceLine />);
    expect(await screen.findByText('The delivery price is shown at checkout')).toBeTruthy();
  });
});

describe('the shipping page', () => {
  it('lists the real price of each governorate and the delivery time', async () => {
    const row = { allAreas: true, freeOver: null };
    answer({
      ...range,
      everywhere: false,
      governorates: [
        { en: 'Cairo', ar: 'القاهرة', minFee: 5000, maxFee: 5000, ...row },
        { en: 'Giza', ar: 'الجيزة', minFee: 9000, maxFee: 9000, ...row },
      ],
    });
    render(<ShippingClient />);
    const list = await screen.findByTestId('delivery-governorates');
    expect(list.textContent).toBe('CairoEGP 50GizaEGP 90');
    expect(document.body.textContent).toContain('2–4 business days');
    // the same calendar as the dates on the product page and the receipt: no Friday unless the shop says otherwise
    expect(screen.getByTestId('delivery-days-rule').textContent).toContain('do not include Friday');
    expect(deliveryDaysRule([5, 6], 'ar')).toContain('من غير الجمعة والسبت');
    expect(deliveryDaysRule([], 'en')).not.toContain('do not include');
    expect(document.body.textContent).toContain('If your governorate is not listed');
  });

  it('a zone with a stored "free over" of 0 charges its price and shows no free-over line', async () => {
    h.zones = [
      {
        id: 'z1',
        name: 'Cairo',
        nameAr: null,
        areas: ['Maadi'],
        areasAr: [],
        deliveryFee: 4500,
        freeShippingThreshold: 0,
        estimatedDaysMin: null,
        estimatedDaysMax: null,
      },
    ];
    answer({ ...base, governorates: undefined });
    render(<ShippingClient />);
    const list = await screen.findByTestId('delivery-zones');
    expect(list.textContent).toContain('EGP 45');
    expect(list.textContent).not.toMatch(/free|مجاني/i);
  });

  it('keeps the text below the prices hidden until the prices have their height (no jump)', async () => {
    let reply: (v: unknown) => void = () => {};
    h.get.mockReturnValue(new Promise(r => (reply = r)));
    render(<ShippingClient />);
    const below = () => screen.getByText('Follow your order').closest('section')?.className;
    expect(below()).toContain('invisible');
    reply({ success: true, data: base });
    await waitFor(() => expect(below()).not.toContain('invisible'));
  });

  it('promises no tracking email to a shopper who gave no address', async () => {
    answer(base);
    render(<ShippingClient />);
    await waitFor(() => expect(document.body.textContent).toContain('Delivery EGP 50'));
    expect(document.body.textContent).not.toContain("you'll receive an email");
    expect(document.body.textContent).toContain('the link you see after ordering');
  });
});

describe('the cart total agrees with the delivery row (first live Bosta order)', () => {
  it('adds ONE known fee; never a range, a free place, a missing answer or an unset price', () => {
    expect(cartAddableDeliveryFee({ ...base, minFee: 10000, maxFee: 10000 })).toBe(10000);
    expect(cartAddableDeliveryFee(range)).toBeNull();
    expect(cartAddableDeliveryFee(unset)).toBeNull();
    expect(cartAddableDeliveryFee(null)).toBeNull();
    expect(cartAddableDeliveryFee({ ...base, state: 'free', minFee: 0, maxFee: 0 })).toBeNull();
  });
  it('adds the fee WITH its VAT when the shop charges VAT on top', () => {
    const vat = { ...base, withVat: { min: 5700, max: 5700 } };
    expect(cartAddableDeliveryFee(vat)).toBe(5700);
    expect(cartAddableDeliveryFee({ ...vat, withVat: { min: 5700, max: 10300 } })).toBeNull();
  });
});
