// @vitest-environment jsdom
/** Register row 732: the affiliate sign-up phone says the localized checkout sentence under the field and sends nothing. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

const h = vi.hoisted(() => ({ lang: { current: 'ar' as 'en' | 'ar' }, fetch: vi.fn() }));

vi.mock('@ebda/ui/ready-form', () => ({
  ReadyForm: ({
    onSubmit,
    children,
  }: {
    onSubmit: (e: React.FormEvent) => void;
    children: React.ReactNode;
  }) => <form onSubmit={onSubmit}>{children}</form>,
  ReadySubmit: ({ children }: { children: React.ReactNode }) => (
    <button type="submit">{children}</button>
  ),
}));
vi.mock('../../contexts/StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));
vi.mock('../../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: () => true }),
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    t: (en: string, ar: string) => (h.lang.current === 'ar' ? ar : en),
    language: h.lang.current,
  }),
}));
vi.mock('../../lib/demo-refusal', () => ({ demoRefusalText: () => null }));
vi.mock('../../lib/api', () => ({ API_URL: 'http://api.test' }));
vi.mock('../../lib/affiliate-referral', () => ({ useAffiliateReferral: () => undefined }));
vi.mock('../../templates/shared/display-helpers', () => ({ pickLocalizedName: () => '' }));

import AffiliatePage from './page';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function submitWith(phone: string) {
  vi.stubGlobal('fetch', h.fetch);
  render(<AffiliatePage />);
  const name = (await screen.findByLabelText(/name|الاسم/i, {
    selector: 'input[name="name"]',
  })) as HTMLInputElement;
  fireEvent.change(name, { target: { value: 'Mona' } });
  fireEvent.change(document.querySelector('input[name="email"]')!, {
    target: { value: 'm@x.test' },
  });
  fireEvent.change(document.querySelector('input[name="phone"]')!, { target: { value: phone } });
  fireEvent.submit(name.closest('form')!);
}

describe('affiliate sign-up: phone', () => {
  it('ar: "123" shows the sentence under the field and sends nothing', async () => {
    h.lang.current = 'ar';
    await submitWith('123');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'اكتب رقم موبايل صحيح (مثال: 01012345678)'
    );
    expect(h.fetch).not.toHaveBeenCalled();
  });
  it('en: the same, in English', async () => {
    h.lang.current = 'en';
    await submitWith('123');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Please enter a valid phone number (e.g. 01012345678)'
    );
    expect(h.fetch).not.toHaveBeenCalled();
  });
});
