import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// The signed order page is open to anyone holding the link. A guest has no account, so only an order that
// belongs to one tells the reader to sign in.

vi.mock('next/headers', () => ({ headers: async () => ({ get: () => 'shop.example' }) }));

import OrderStatusPage from './page';

const summary = {
  orderNumber: '1001',
  status: 'pending',
  total: 75_050,
  currency: 'EGP',
  area: null,
  items: [],
};

async function html(extra: { locale: 'ar' | 'en'; accountOrder?: boolean }) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ success: true, data: { ...summary, ...extra } }))
  );
  return renderToStaticMarkup(await OrderStatusPage({ params: Promise.resolve({ token: 'tok' }) }));
}

afterEach(() => vi.unstubAllGlobals());

describe('the sign-in line on the signed order page', () => {
  it.each([
    ['en' as const, 'Sign in to your account'],
    ['ar' as const, 'سجّل دخولك'],
  ])('shows for an account order only (%s)', async (locale, line) => {
    expect(await html({ locale, accountOrder: true })).toContain(line);
    expect(await html({ locale, accountOrder: false })).not.toContain(line);
    // an API that does not send the flag yet: say nothing rather than send a guest to sign in
    expect(await html({ locale })).not.toContain(line);
  });
});
