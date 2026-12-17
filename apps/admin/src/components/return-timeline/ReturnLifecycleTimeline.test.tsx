// @vitest-environment jsdom
/** The return history names the refund method in the merchant's language, never the stored code. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import ar from '../../i18n/messages/ar.json';
import en from '../../i18n/messages/en.json';

const apiGet = vi.fn();
vi.mock('../../lib/api', () => ({ apiGet: (...a: unknown[]) => apiGet(...a) }));

import { ReturnLifecycleTimeline } from './ReturnLifecycleTimeline';

afterEach(cleanup);

it.each([
  ['ar', ar, 'cash', 'كاش'],
  ['en', en, 'cash', 'Cash'],
  ['ar', ar, 'bank_transfer', 'تحويل بنكي'],
  ['en', en, 'original_payment', 'Original payment method'],
] as const)(
  'names the refund method in words (%s, case %#)',
  async (locale, messages, method, words) => {
    apiGet.mockResolvedValue({
      data: {
        timeline: [
          {
            id: 'e1',
            at: '2026-12-01T10:00:00.000Z',
            action: 'return.completed',
            details: { refundMethod: method },
            actorName: null,
            actorRole: null,
          },
        ],
      },
    });
    render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="Africa/Cairo">
        <ReturnLifecycleTimeline storeId="s1" returnId="r1" />
      </NextIntlClientProvider>
    );
    fireEvent.click(screen.getByRole('button'));
    const line = await screen.findByText(new RegExp(`${words}$`));
    expect(line.textContent).not.toContain(method);
  }
);

it.each([
  ['en', en, 'Could not load the return timeline'],
  ['ar', ar, 'مقدرناش نحمّل مسار الإرجاع'],
] as const)(
  'a failed load says so, never "no events yet" (%s)',
  async (locale, messages, words) => {
    // what the real client resolves for a failed request (it never rejects); the real client itself is run in
    // ReturnLifecycleTimeline.load.test.tsx
    apiGet.mockResolvedValue({ data: null, error: { code: 'SERVER_ERROR', status: 500 } });
    render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="Africa/Cairo">
        <ReturnLifecycleTimeline storeId="s1" returnId="r1" />
      </NextIntlClientProvider>
    );
    fireEvent.click(screen.getByRole('button'));
    expect((await screen.findByRole('alert')).textContent).toContain(words);
    expect(screen.queryByText(/No timeline events yet|لسه مفيش أحداث في المسار/)).toBeNull();
  }
);
