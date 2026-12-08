// @vitest-environment jsdom
/**
 * COD-RECEIPT-PENDING-MARKER-1: what a merchant sees on the order page and in the list when the receipt of a paid cash on
 * delivery order is pending. Real en + ar catalogue strings (a missing key would render as the raw key and fail here).
 * Nothing renders for a healthy order, and nothing for an UNKNOWN state (the API omits the field): unknown is not empty.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import en from '@/i18n/messages/en.json';
import ar from '@/i18n/messages/ar.json';

const loc = vi.hoisted(() => ({ current: 'en' as 'en' | 'ar' }));
vi.mock('next-intl', async () => {
  const en = (await import('@/i18n/messages/en.json')).default as Record<string, unknown>;
  const ar = (await import('@/i18n/messages/ar.json')).default as Record<string, unknown>;
  const dig = (root: unknown, path: string): unknown =>
    path
      .split('.')
      .reduce<unknown>(
        (x, k) => (x && typeof x === 'object' ? (x as Record<string, unknown>)[k] : undefined),
        root
      );
  const translator = (ns: string) => {
    const get = (k: string) => dig(loc.current === 'ar' ? ar : en, `${ns}.${k}`);
    return Object.assign(
      (k: string) => (typeof get(k) === 'string' ? (get(k) as string) : `MISSING:${ns}.${k}`),
      {
        has: (k: string) => typeof get(k) === 'string',
      }
    );
  };
  return { useTranslations: translator, useLocale: () => loc.current };
});

import { ReceiptPendingNotice } from './ReceiptPendingNotice';

afterEach(() => cleanup());

const text = () => document.body.textContent ?? '';

describe('ReceiptPendingNotice', () => {
  it('pending + delivered: says the order is delivered and paid, and where to try again (en)', () => {
    loc.current = 'en';
    render(
      <ReceiptPendingNotice storeId="s1" order={{ status: 'delivered', receiptPending: true }} />
    );
    expect(screen.getByTestId('receipt-pending-notice')).toBeTruthy();
    expect(text()).toBe(
      `${en.orders.detail.receiptPending.title}${en.orders.detail.receiptPending.bodyDelivered}${en.orders.detail.receiptPending.openList}`
    );
    expect(text()).toContain('delivered and paid');
    expect(text()).toContain('Ebda Store');
    expect(text()).toContain('try again from the orders page');
    expect(text()).not.toContain('MISSING');
  });

  it('pending + delivered (ar): Egyptian copy, brand name, no technical words', () => {
    loc.current = 'ar';
    render(
      <ReceiptPendingNotice storeId="s1" order={{ status: 'delivered', receiptPending: true }} />
    );
    expect(text()).toBe(
      `${ar.orders.detail.receiptPending.title}${ar.orders.detail.receiptPending.bodyDelivered}${ar.orders.detail.receiptPending.openList}`
    );
    expect(text()).toContain('اتسلّم وفلوسه اتحصّلت');
    expect(text()).toContain('Ebda Store');
    expect(text()).not.toContain('MISSING');
    expect(text()).not.toMatch(/savepoint|serial|job|سيريال/i);
  });

  it('pending but not delivered yet: says paid only, never "delivered" (en + ar)', () => {
    for (const l of ['en', 'ar'] as const) {
      loc.current = l;
      render(
        <ReceiptPendingNotice storeId="s1" order={{ status: 'confirmed', receiptPending: true }} />
      );
      const body = (l === 'en' ? en : ar).orders.detail.receiptPending.bodyPaid;
      expect(text()).toContain(body);
      expect(text()).not.toContain(l === 'en' ? 'delivered' : 'اتسلّم');
      cleanup();
    }
  });

  it.each(['en', 'ar'] as const)(
    'paid too long ago for a retry (%s): no retry is suggested, it says what to do and opens the contact form',
    l => {
      loc.current = l;
      const opened = vi.fn();
      window.addEventListener('ebda:open-contact', opened);
      render(
        <ReceiptPendingNotice
          storeId="s1"
          order={{ status: 'delivered', receiptPending: true, receiptCanRetry: false }}
        />
      );
      const copy = (l === 'en' ? en : ar).orders.detail.receiptPending;
      expect(text()).toContain(copy.bodyTooOld);
      expect(text()).not.toContain(copy.bodyDelivered);
      expect(text()).not.toContain('MISSING');
      expect(screen.queryByRole('link')).toBeNull();
      fireEvent.click(screen.getByRole('button'));
      expect(opened).toHaveBeenCalledTimes(1);
      window.removeEventListener('ebda:open-contact', opened);
    }
  );

  it('healthy order (receiptPending false): nothing', () => {
    render(
      <ReceiptPendingNotice storeId="s1" order={{ status: 'delivered', receiptPending: false }} />
    );
    expect(screen.queryByTestId('receipt-pending-notice')).toBeNull();
    expect(text()).toBe('');
  });

  it('unknown state (field absent): nothing, never a false pending or issued', () => {
    const { container } = render(
      <ReceiptPendingNotice storeId="s1" order={{ status: 'delivered' }} />
    );
    expect(container.innerHTML).toBe('');
  });

  it('is a status line with no button of its own: it links to the orders page, where the retry is', () => {
    loc.current = 'en';
    render(
      <ReceiptPendingNotice storeId="s1" order={{ status: 'delivered', receiptPending: true }} />
    );
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link').getAttribute('href')).toBe('/stores/s1/orders');
  });
});
