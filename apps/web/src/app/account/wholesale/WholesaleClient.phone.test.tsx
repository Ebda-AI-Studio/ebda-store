// @vitest-environment jsdom
/** Register row 732: the wholesale "Business phone" says the same localized sentence as checkout, under the field, and sends nothing. */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

const h = vi.hoisted(() => ({
  status: vi.fn(),
  apply: vi.fn(),
  lang: { current: 'ar' as 'en' | 'ar' },
}));

vi.mock('@/lib/api', () => ({
  api: {
    getWholesaleStatus: h.status,
    getWholesaleProducts: vi.fn(),
    applyForWholesale: h.apply,
  },
}));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string, ar: string) => (h.lang.current === 'ar' ? ar : en) }),
}));
vi.mock('../../../hooks/useLocalePrice', () => ({
  useLocalePrice: () => (n: number) => `EGP ${n}`,
}));
vi.mock('../../../components/StoreLink', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@ebda/ui', () => ({
  Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} />,
}));

import WholesaleClient from './WholesaleClient';

beforeEach(() => {
  h.status.mockResolvedValue({ success: true, data: { isWholesale: false, application: null } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function submitWith(phone: string) {
  render(<WholesaleClient />);
  await screen.findByTestId('wholesale-consent');
  const inputs = Array.from(
    document.querySelectorAll('input:not([type="checkbox"])')
  ) as HTMLInputElement[];
  fireEvent.change(inputs[0]!, { target: { value: 'Cairo Traders' } });
  fireEvent.change(inputs[2]!, { target: { value: phone } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.submit(inputs[0]!.closest('form')!);
}

describe('wholesale form: business phone', () => {
  it('ar: "123" shows the localized sentence under the field and sends nothing', async () => {
    h.lang.current = 'ar';
    await submitWith('123');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'اكتب رقم موبايل صحيح (مثال: 01012345678)'
    );
    expect(h.apply).not.toHaveBeenCalled();
  });
  it('en: the same, in English', async () => {
    h.lang.current = 'en';
    await submitWith('123');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Please enter a valid phone number (e.g. 01012345678)'
    );
    expect(h.apply).not.toHaveBeenCalled();
  });
});
