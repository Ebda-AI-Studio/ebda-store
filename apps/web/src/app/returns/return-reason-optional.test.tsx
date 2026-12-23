// @vitest-environment jsdom
/**
 * RETURN-REASON-88-1222: both shopper return forms send a request with no reason chosen, and say the field
 * is optional.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

const { apiPost } = vi.hoisted(() => ({ apiPost: vi.fn() }));
let signedIn = false;

vi.mock('next/image', () => ({ default: () => null }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../components/StoreLink', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  // the real one calls it for a shop with no page text of its own, and shows `after` only under such text
  CmsPageContent: ({ fallback }: { fallback: () => React.ReactNode }) => <div>{fallback()}</div>,
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1', returnWindowDays: 14 } }),
  useStoreContact: () => ({ email: 'shop@example.com' }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', isRtl: false, t: (en: string) => en }),
}));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: signedIn, isLoading: false }),
}));
vi.mock('../../hooks/useNumerals', () => ({ useNumerals: () => ({ localize: String }) }));
vi.mock('../../lib/api', () => ({
  API_URL: '/api/v1',
  api: {
    post: apiPost,
    // the signed-in form reads its orders through the client too; the answer is the fetch stubbed below
    getOrders: async () => (await fetch('/api/v1/public/orders')).json(),
  },
}));

import ReturnsClient from './ReturnsClient';
import GuestReturnForm from './GuestReturnForm';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  apiPost.mockReset();
  signedIn = false;
});

describe('guest return form', () => {
  it('sends a request with no reason chosen', async () => {
    apiPost.mockResolvedValue({ success: true, data: { returnNumber: 'RET-1' } });
    render(<GuestReturnForm />);
    fireEvent.change(screen.getByLabelText(/Order number/i), { target: { value: 'EB-1' } });
    fireEvent.change(screen.getByLabelText(/Phone or email/i), {
      target: { value: '01012345678' },
    });
    expect(screen.getByLabelText('Reason (optional)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Request a return' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost.mock.calls[0][1]).toMatchObject({ orderNumber: 'EB-1', reason: '' });
  });
});

describe('signed-in return form', () => {
  it('sends a request with no reason chosen', async () => {
    signedIn = true;
    const order = {
      id: 'o1',
      orderNumber: 'EB-1',
      status: 'delivered',
      items: [{ id: 'i1', productId: 'p1', quantity: 1, product: { name: 'Scarf' } }],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ success: true, data: { orders: [order] } }),
      }))
    );
    apiPost.mockResolvedValue({ success: true, data: { return: { returnNumber: 'RET-2' } } });
    render(<ReturnsClient />);
    await screen.findByRole('option', { name: /#EB-1/ });
    fireEvent.change(document.getElementById('return-order')!, { target: { value: 'o1' } });
    fireEvent.click(screen.getByRole('checkbox'));
    const select = document.getElementById('return-reason') as HTMLSelectElement;
    expect(select.required).toBe(false);
    expect(screen.getByLabelText('Reason for Return (optional)')).toBe(select);
    fireEvent.submit(select.closest('form')!);
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost.mock.calls[0][1]).toMatchObject({ orderId: 'o1', reason: '' });
  });
});
