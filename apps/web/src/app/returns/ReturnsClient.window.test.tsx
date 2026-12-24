// @vitest-environment jsdom
/**
 * The returns page says only what the shop chose. Through the REAL CmsPageContent (fetch stubbed), for a window of
 * none (not declared), 0 and 14 days, in English and Arabic, with and without the shop's own returns text:
 *  - 0 days: one clear statement and how to reach the shop; no "hassle-free" line, no eligibility, steps or refund blocks
 *  - 14 days: the standard blocks as before, without a "hassle-free" tagline (the shop chose a window, not that returns are easy)
 *  - not declared: nothing promised that the shop did not choose
 *  - an own text replaces the standard blocks (title + text), the request form stays for shops that accept returns
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';

let lang: 'ar' | 'en' = 'en';
let returnWindowDays: number | null | undefined = undefined;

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
vi.mock('../../components', async () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CmsPageContent: (
    await vi.importActual<typeof import('../../components/CmsPageContent')>(
      '../../components/CmsPageContent'
    )
  ).CmsPageContent,
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1', returnWindowDays } }),
  useStoreContact: () => ({ email: 'shop@example.com' }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: lang,
    isRtl: lang === 'ar',
    t: (en: string, ar: string) => (lang === 'ar' ? ar : en),
  }),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: false }) }));
vi.mock('../../hooks/useNumerals', () => ({ useNumerals: () => ({ localize: String }) }));
vi.mock('./GuestReturnForm', () => ({ default: () => null }));

import ReturnsClient from './ReturnsClient';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  lang = 'en';
  returnWindowDays = undefined;
});

const OWN = {
  data: {
    page: {
      id: 'p',
      storeId: 'store-1',
      slug: 'returns',
      title: 'Our own returns',
      titleAr: 'إرجاعنا',
      contentHtml: '<p>OWN TEXT EN</p>',
      contentHtmlAr: '<p>نصنا بالعربي</p>',
    },
  },
};

function stubFetch(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ status, ok: status < 400, json: async () => body }))
  );
}

async function show(l: 'ar' | 'en', days: number | null | undefined, own: boolean) {
  lang = l;
  returnWindowDays = days;
  if (own) stubFetch(200, OWN);
  else stubFetch(200, { data: { page: null } });
  const { container } = render(<ReturnsClient />);
  await waitFor(() => expect(container.querySelector('.animate-spin')).toBeNull());
  return container.textContent ?? '';
}

const HASSLE = /hassle-free|سياسة إرجاع سهلة/;
const BLOCKS =
  /Return Eligibility|How to Return an Item|Refund Information|أهلية الإرجاع|كيفية إرجاع منتج|معلومات الاسترداد/;
const FORM = /Request a Return|طلب إرجاع/;

describe('window of 0: returns are not accepted', () => {
  for (const l of ['en', 'ar'] as const) {
    it(`${l}: one statement and how to reach the shop, no promises`, async () => {
      const text = await show(l, 0, false);
      expect(text).toMatch(l === 'en' ? /Returns Not Accepted/ : /الإرجاع غير متاح/);
      expect(text).toMatch(
        l === 'en' ? /damaged, faulty or not as described/ : /تالف أو معيب أو غير مطابق/
      );
      expect(text).toContain('shop@example.com');
      expect(text).not.toMatch(HASSLE);
      expect(text).not.toMatch(BLOCKS);
      expect(text).not.toMatch(FORM);
      expect(text).not.toMatch(/credited to your original|original shipping costs|we will help/i);
    });
  }
});

describe('window of 14 days: only what the shop set (RETURNS-DEFAULT-1221, rows 3532 and 3500)', () => {
  for (const l of ['en', 'ar'] as const) {
    it(`${l}: the set window renders; no condition the shop never set renders; one neutral line and the form`, async () => {
      const text = await show(l, 14, false);
      // the one thing the shop set
      expect(text).toMatch(/14/);
      // nothing the shop did not set: no tagline, no eligibility / steps / refund blocks, no packaging, tags, receipt or shipping line
      expect(text).not.toMatch(HASSLE);
      expect(text).not.toMatch(BLOCKS);
      expect(text).not.toMatch(
        /original packaging|tags attached|original receipt|proof of purchase|shipping costs are non-refundable|credited to your original|في العبوة الأصلية|بالإيصال الأصلي|الشحن الأصلية غير قابلة|يُرَدّ المبلغ إلى وسيلة الدفع الأصلية/
      );
      // one neutral line above the form says how to start, and the request form stays
      expect(text).toContain(
        l === 'en'
          ? 'Send a return request below; the shop will contact you'
          : 'ابعت طلب الإرجاع من هنا والمحل هيتواصل معاك'
      );
      // the contact link names the shop, not a support team
      expect(text).toContain(l === 'en' ? 'Contact the shop' : 'تواصل مع المحل');
      expect(text).not.toMatch(/support team|فريق الدعم/);
      expect(text).toMatch(FORM);
      // the cash-on-delivery refund line stays as its own line: how the product works, not a merchant promise (#1595)
      expect(text).toMatch(
        l === 'en' ? /cash on delivery the shop chooses/ : /كاش عند الاستلام، المتجر هو اللي بيحدد/
      );
      expect(text).not.toMatch(
        /will be credited to your original|يُرَدّ المبلغ إلى وسيلة الدفع الأصلية/
      );
    });
  }
  it('a window of 0 and an undeclared window show no contact line (nothing is accepted / nothing promised)', async () => {
    for (const days of [0, undefined] as const) {
      const text = await show('en', days, false);
      expect(text).not.toContain('Send a return request below; the shop will contact you');
    }
  });
  it('the success message promises no timing: the shop will review the request and contact the customer', () => {
    for (const f of ['ReturnsClient.tsx', 'GuestReturnForm.tsx']) {
      const src = readFileSync(path.join(__dirname, f), 'utf8');
      expect(src).not.toMatch(/contact you shortly|نكلّمك قريب/);
      expect(src).toContain('The shop will review your request and contact you.');
      expect(src).toContain('المحل هيراجع طلبك ويتواصل معاك.');
    }
  });
});

describe('no window declared: nothing the shop did not choose', () => {
  for (const l of ['en', 'ar'] as const) {
    it(`${l}: the statutory right only, no easy-returns line, no steps, no refund method`, async () => {
      const text = await show(l, undefined, false);
      expect(text).toMatch(l === 'en' ? /181 of 2018/ : /181 لسنة 2018/);
      expect(text).not.toMatch(HASSLE);
      expect(text).not.toMatch(BLOCKS);
      expect(text).toMatch(FORM);
    });
  }
});

describe('the shop wrote its own returns text', () => {
  for (const l of ['en', 'ar'] as const) {
    for (const days of [null, 0, 14] as const) {
      it(`${l}, window ${days}: title and own text replace the standard blocks`, async () => {
        const text = await show(l, days, true);
        expect(text).toContain(l === 'en' ? 'Our own returns' : 'إرجاعنا');
        expect(text).toContain(l === 'en' ? 'OWN TEXT EN' : 'نصنا بالعربي');
        expect(text).not.toMatch(HASSLE);
        expect(text).not.toMatch(BLOCKS);
        expect(text).not.toMatch(/Returns Not Accepted|الإرجاع غير متاح|181/);
        // the enforced window alone decides whether a request can be started
        if (days === 0) expect(text).not.toMatch(FORM);
        else expect(text).toMatch(FORM);
      });
    }
  }

  it('a page the shop switched off (410) shows "Page unavailable" and no request form', async () => {
    returnWindowDays = 14;
    stubFetch(410, {});
    const { container } = render(<ReturnsClient />);
    await waitFor(() => expect(container.textContent).toContain('Page unavailable'));
    expect(container.textContent).not.toMatch(FORM);
  });
});

// Row 3443 asked for this line in Egyptian Arabic; RETURNS-DEFAULT-1221 ("only what's set") then removed the line,
// because the delivery fee rule is not a shop setting. No wording of it may come back.
describe('the default page says nothing about the delivery fee (row 3443, RETURNS-DEFAULT-1221)', () => {
  for (const l of ['en', 'ar'] as const) {
    for (const days of [0, 14] as const) {
      it(`${l}: window ${days} shows no delivery-fee line, in any wording`, async () => {
        expect(await show(l, days, false)).not.toMatch(
          /Original shipping costs|تكاليف الشحن الأصلية/
        );
      });
    }
  }
});
