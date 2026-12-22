// @vitest-environment jsdom
/** A signed-in shopper's refused or unanswered return says what really happened, in the page's own words. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ code: 'INVALID_QUANTITY' }));
vi.mock('../../lib/api', () => ({
  API_URL: '',
  api: {
    getOrders: async () => ({
      success: true,
      data: {
        orders: [
          {
            id: 'o1',
            orderNumber: '1001',
            status: 'delivered',
            items: [{ id: 'i1', productId: 'p1', quantity: 1, product: { name: 'Shirt' } }],
          },
        ],
        meta: { totalPages: 1 },
      },
    }),
    post: async () => ({ success: false, error: { code: h.code, message: 'server text' } }),
  },
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/returns' }));
vi.mock('../../components/StoreLink', () => ({
  default: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('../../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CmsPageContent: (p: { fallback: () => React.ReactNode }) => <>{p.fallback()}</>,
}));
vi.mock('@ebda/ui', () => ({
  Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} />,
  Select: (p: {
    id: string;
    value: string;
    onChange: React.ChangeEventHandler<HTMLSelectElement>;
    options: Array<{ value: string; label: string }>;
  }) => (
    <select id={p.id} value={p.value} onChange={p.onChange}>
      {p.options.map(o => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1', returnWindowDays: 14 } }),
  useStoreContact: () => ({ email: 'shop@example.com' }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../contexts/LanguageContext', () => {
  const t = (en: string) => en;
  return { useLanguage: () => ({ language: 'en', isRtl: false, t }) };
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../../hooks/useNumerals', () => ({ useNumerals: () => ({ localize: String }) }));
vi.mock('./GuestReturnForm', () => ({ default: () => null }));

import ReturnsClient from './ReturnsClient';

const settle = () =>
  act(async () => {
    await new Promise(r => setTimeout(r, 30));
  });

afterEach(cleanup);

async function send(code: string) {
  h.code = code;
  const { container } = render(<ReturnsClient />);
  await settle();
  fireEvent.change(container.querySelector('#return-order')!, { target: { value: 'o1' } });
  fireEvent.click(container.querySelector('input[type="checkbox"]')!);
  const reason = container.querySelector<HTMLSelectElement>('#return-reason')!;
  fireEvent.change(reason, { target: { value: reason.options[1]!.value } });
  fireEvent.submit(container.querySelector('form')!);
  await settle();
}

describe('a signed-in return that did not go through', () => {
  it.each([
    [
      'INVALID_QUANTITY',
      'One of these items may already have a return request. Contact the store.',
    ],
    ['INVALID_ORDER', 'This order is not eligible for a return request.'],
    [
      'TIMEOUT',
      'We could not confirm that your return request arrived. Check your connection and try again.',
    ],
  ])('%s', async (code, words) => {
    await send(code);
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText('server text')).toBeNull();
  });
});
