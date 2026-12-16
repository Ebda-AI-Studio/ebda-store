// @vitest-environment jsdom
/**
 * SHOP-PHONE-AT-SETUP-1216: the number the merchant keeps at setup is the store's `phone`, and the storefront contact page shows it
 * as a call link (spaces stripped for the dialer). No store phone = no phone line (the private sign-up mobile never appears).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({ phone: null as string | null }));
vi.mock('@/lib/api', () => ({ api: { submitContact: vi.fn() } }));
vi.mock('../../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@ebda/ui', () => ({
  Button: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
  Input: ({ label }: { label: string }) => <label>{label}</label>,
  Textarea: ({ label }: { label: string }) => <label>{label}</label>,
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({
    store: { name: 'S', settings: {}, email: null, phone: h.phone, address: null },
  }),
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'ar', isRtl: true, t: (_en: string, ar: string) => ar }),
  translations: { Email: 'البريد' } as Record<string, string>,
}));
vi.mock('../../templates/shared/display-helpers', () => ({ resolveAddressHref: () => null }));

import ContactClient from './ContactClient';

afterEach(cleanup);

describe('storefront contact page shows the shop phone', () => {
  it('a store phone is a tel: link, spaces stripped, LTR', () => {
    h.phone = '010 1234 5678';
    const { container } = render(<ContactClient />);
    const a = container.querySelector('a[href^="tel:"]') as HTMLAnchorElement;
    expect(a).not.toBeNull();
    expect(a.getAttribute('href')).toBe('tel:01012345678');
    expect(a.getAttribute('dir')).toBe('ltr');
    expect(a.textContent).toBe('010 1234 5678');
  });

  it('no store phone: no call link at all', () => {
    h.phone = null;
    const { container } = render(<ContactClient />);
    expect(container.querySelector('a[href^="tel:"]')).toBeNull();
  });
});
