// @vitest-environment jsdom
/**
 * B2B review I2: the product 404 shows a wholesale-only product to an approved buyer, and nothing else changes.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  auth: { isAuthenticated: true } as { isAuthenticated: boolean } | null,
  getWholesaleProduct: vi.fn(),
}));

const nav = vi.hoisted(() => ({
  params: { slug: 'bulk%20tea-ab12' } as { slug?: string },
  pathname: '/products/bulk%20tea-ab12',
}));
vi.mock('next/navigation', () => ({
  useParams: () => nav.params,
  usePathname: () => nav.pathname,
}));
vi.mock('../../../contexts/AuthContext', () => ({ useOptionalAuth: () => h.auth }));
vi.mock('@/lib/api', () => ({ api: { getWholesaleProduct: h.getWholesaleProduct } }));
vi.mock('./ProductDetailClient', () => ({
  default: ({ initialProduct }: { initialProduct: { name: string } }) => (
    <div data-testid="pdp">{initialProduct.name}</div>
  ),
}));

import WholesaleProductFallback from './WholesaleProductFallback';

const notFound = <div data-testid="404">not found</div>;

beforeEach(() => {
  h.auth = { isAuthenticated: true };
  h.getWholesaleProduct.mockReset();
  nav.params = { slug: 'bulk%20tea-ab12' };
  nav.pathname = '/products/bulk%20tea-ab12';
});
afterEach(cleanup);

describe('WholesaleProductFallback', () => {
  it('an approved buyer gets the product page (the slug is decoded before the call)', async () => {
    h.getWholesaleProduct.mockResolvedValue({
      success: true,
      data: { product: { id: 'p', name: 'Bulk tea' } },
    });
    render(<WholesaleProductFallback>{notFound}</WholesaleProductFallback>);
    await waitFor(() => expect(screen.getByTestId('pdp').textContent).toBe('Bulk tea'));
    expect(h.getWholesaleProduct).toHaveBeenCalledWith('bulk tea-ab12');
    expect(screen.queryByTestId('404')).toBeNull();
  });

  it('rendered by the app-wide 404 (no route param) it reads the slug from the language-prefixed URL', async () => {
    nav.params = {};
    nav.pathname = '/ar/products/bulk%20tea-ab12';
    h.getWholesaleProduct.mockResolvedValue({
      success: true,
      data: { product: { id: 'p', name: 'Bulk tea' } },
    });
    render(<WholesaleProductFallback>{notFound}</WholesaleProductFallback>);
    await waitFor(() => expect(screen.getByTestId('pdp').textContent).toBe('Bulk tea'));
    expect(h.getWholesaleProduct).toHaveBeenCalledWith('bulk tea-ab12');
  });

  it('on a URL that is not a product it never calls the buyer route', () => {
    nav.params = {};
    nav.pathname = '/en/does-not-exist';
    render(<WholesaleProductFallback>{notFound}</WholesaleProductFallback>);
    expect(h.getWholesaleProduct).not.toHaveBeenCalled();
    expect(screen.getByTestId('404')).toBeTruthy();
  });

  it('a signed-in shopper who is not a member keeps the 404', async () => {
    h.getWholesaleProduct.mockResolvedValue({ success: false, error: { code: 'NOT_FOUND' } });
    render(<WholesaleProductFallback>{notFound}</WholesaleProductFallback>);
    await waitFor(() => expect(h.getWholesaleProduct).toHaveBeenCalled());
    expect(screen.getByTestId('404')).toBeTruthy();
    expect(screen.queryByTestId('pdp')).toBeNull();
  });

  it('an anonymous visitor keeps the 404 and never calls the buyer route', () => {
    h.auth = { isAuthenticated: false };
    render(<WholesaleProductFallback>{notFound}</WholesaleProductFallback>);
    expect(screen.getByTestId('404')).toBeTruthy();
    expect(h.getWholesaleProduct).not.toHaveBeenCalled();
  });

  it('outside an AuthProvider it renders the 404 and does not throw', () => {
    h.auth = null;
    render(<WholesaleProductFallback>{notFound}</WholesaleProductFallback>);
    expect(screen.getByTestId('404')).toBeTruthy();
    expect(h.getWholesaleProduct).not.toHaveBeenCalled();
  });
});
