// @vitest-environment jsdom
/**
 * #2053 — the bundle stock note, rendered. The server refuses a box when a
 * component has less stock than the requested quantity needs (the atomic
 * decrement in OrderService.create, Ruling T5-c), so the note fires on
 * `available < quantity` — and it must name the case: sold out vs. only N.
 * Both layouts (`card` on /cart, `row` in the checkout summary), both
 * languages.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';

let lang: 'en' | 'ar' = 'en';
vi.mock('../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    isRtl: lang === 'ar',
    t: (en: string, ar: string) => (lang === 'ar' ? ar : en),
  }),
}));
vi.mock('../hooks/useNumerals', () => ({
  useNumerals: () => ({
    localize: (v: string | number) => String(v),
    money: (minor: number) => String(minor / 100),
    numerals: 'latn',
  }),
  useStoreNumerals: () => 'latn',
}));
vi.mock('../hooks/useLocalePrice', () => ({
  useLocalePrice: () => (n: number) => `${n / 1000} EGP`,
}));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt }: { alt?: string }) => React.createElement('img', { alt }),
}));

import { BundleLine } from './BundleLine';

const base = { name: 'Ramadan Box', nameAr: 'صندوق رمضان', image: null, total: 12000 };

afterEach(() => {
  cleanup();
  lang = 'en';
});

const note = (c: HTMLElement) => c.querySelector('[data-bundle-stock-note]')?.textContent ?? null;

describe.each(['card', 'row'] as const)('BundleLine stock note (%s)', variant => {
  it('renders nothing when enough stock covers the quantity', () => {
    const { container } = render(
      <BundleLine {...base} quantity={2} available={2} variant={variant} />
    );
    expect(note(container)).toBeNull();
  });

  it('renders nothing when availability is unknown', () => {
    const { container } = render(<BundleLine {...base} quantity={2} variant={variant} />);
    expect(note(container)).toBeNull();
  });

  it('says "Only N available" — not "Out of stock" — for a partial shortfall', () => {
    const { container } = render(
      <BundleLine {...base} quantity={5} available={2} variant={variant} />
    );
    expect(note(container)).toBe('Only 2 available');
  });

  it('says "Out of stock" when none are left', () => {
    const { container } = render(
      <BundleLine {...base} quantity={1} available={0} variant={variant} />
    );
    expect(note(container)).toBe('Out of stock');
  });

  it('localizes both cases in Arabic', () => {
    lang = 'ar';
    const partial = render(<BundleLine {...base} quantity={5} available={2} variant={variant} />);
    expect(note(partial.container)).toBe('المتوفر 2 بس');
    cleanup();
    const none = render(<BundleLine {...base} quantity={1} available={0} variant={variant} />);
    expect(note(none.container)).toBe('غير متوفر');
  });
});

describe('BundleLine: the no-image placeholder is contained (tap-target guard finding)', () => {
  it.each(['card', 'row'] as const)(
    'the %s thumbnail that holds the absolute MissingImage layer is positioned',
    variant => {
      lang = 'en';
      const { container } = render(
        <BundleLine {...base} quantity={1} variant={variant} onRemove={() => {}} />
      );
      const layer = container.querySelector('[data-missing-image]') as HTMLElement;
      expect(layer).not.toBeNull();
      // An absolute inset-0 layer escapes to the page when no ancestor up to the first overflow box is `relative`:
      // it then sat over the cart breadcrumb and swallowed its taps.
      let el: HTMLElement | null = layer.parentElement;
      let positioned = false;
      while (el && el !== container) {
        if (el.className.split(/\s+/).includes('relative')) {
          positioned = true;
          break;
        }
        el = el.parentElement;
      }
      expect(positioned).toBe(true);
    }
  );
});

describe.each(['card', 'row'] as const)('BundleLine refused box (%s)', variant => {
  it('says what a refused product line says, and not "out of stock"', () => {
    const { container } = render(
      <BundleLine {...base} variant={variant} quantity={1} available={0} unavailable />
    );
    expect(container.querySelector('[data-cart-line-unavailable]')?.textContent).toBe(
      'No longer available — remove it to check out'
    );
    expect(note(container)).toBeNull();
  });
});
