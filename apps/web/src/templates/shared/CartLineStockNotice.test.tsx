// @vitest-environment jsdom
/** A line short of stock says so in its own words: it comes back, so it never says "no longer available". */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';

vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string) => en }),
}));
vi.mock('../../hooks/useNumerals', () => ({
  useNumerals: () => ({ localize: (v: string | number) => String(v) }),
}));

import { CartLineStockNotice } from './CartLineUnavailable';

afterEach(cleanup);

describe('CartLineStockNotice', () => {
  it.each([
    [0, 'Out of stock'],
    [2, 'Only 2 available'],
  ])('with %i left says "%s"', (left, words) => {
    const { container } = render(<CartLineStockNotice left={left} />);
    expect(container.textContent).toBe(words);
  });
});
