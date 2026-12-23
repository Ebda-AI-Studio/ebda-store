// @vitest-environment jsdom
/** The campaign page with the real texts: the Send dialog of a stopped campaign, and the reasons in the list of recipients. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import ar from '../../../../../i18n/messages/ar.json';
import en from '../../../../../i18n/messages/en.json';

const api = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));
vi.mock('../../../../../lib/api', () => api);
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1', campaignId: 'c1' }),
  useRouter: () => ({ push: () => {} }),
}));
vi.mock('../../../../../hooks/useRequireFeature', () => ({
  useRequireFeature: () => ({ gate: null }),
}));
vi.mock('../../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../../components/OrderStatusBadge', () => ({ OrderStatusBadge: () => null }));

import Page from './page';

const AUDIENCE = '/api/v1/stores/s1/campaigns/audience?campaignId=c1';
let campaign: Record<string, unknown>;
let audience: Record<string, unknown> | null;
let recipients: Record<string, unknown>[];

beforeEach(() => {
  campaign = {
    id: 'c1',
    name: 'Sale',
    status: 'draft',
    subject: 'Sale',
    subjectAr: null,
    bodyHtml: '<p>x</p>',
    bodyHtmlAr: null,
    localeStrategy: 'subscriber',
    lastError: 'SEND_STALLED',
    recipientCount: 120,
    sentCount: 80,
    failedCount: 1,
    scheduledAt: null,
    sentAt: null,
  };
  audience = { count: 120, left: 39, dailyCap: 1000, sentLast24h: 80, remainingToday: 920 };
  recipients = [];
  api.apiGet.mockImplementation(async (url: string) => {
    if (url.includes('/audience')) return { data: audience, error: null };
    if (url.includes('/recipients')) return { data: { recipients, nextCursor: null } };
    return { data: { campaign, statusCounts: null, hasSendHistory: true }, error: null };
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const show = (locale: 'ar' | 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en} timeZone="UTC">
      <Page />
    </NextIntlClientProvider>
  );
const pressSend = async (locale: 'ar' | 'en') =>
  fireEvent.click(
    await screen.findByRole('button', {
      name: (locale === 'ar' ? ar : en).campaigns.editor.sendNow,
    })
  );

describe('Send on a stopped campaign', () => {
  it.each([
    ['en', /right now to the 39 people who are left/],
    ['ar', /دلوقتي لـ 39 شخص لسه فاضلين/],
  ] as const)('%s: the dialog names the people who are really left', async (locale, text) => {
    show(locale);
    await pressSend(locale);
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByText((locale === 'ar' ? ar : en).campaigns.errors.sendStalled)).toBeTruthy();
    expect(document.body.textContent).not.toContain('120');
    expect(api.apiGet).toHaveBeenCalledWith(AUDIENCE);
    expect(api.apiPost).not.toHaveBeenCalled();
  });

  it('the number is asked for again when the dialog opens', async () => {
    audience = { ...audience, left: 120 }; // the page was opened before the campaign had started
    show('en');
    await screen.findByText(/120 people will receive/);
    audience = { ...audience, left: 39 };
    await pressSend('en');
    expect(await screen.findByText(/39 people who are left/)).toBeTruthy();
  });

  it.each([
    ['en', en],
    ['ar', ar],
  ] as const)('%s: nobody left: the page says so and opens no dialog', async (locale, m) => {
    audience = { ...audience, left: 0 };
    show(locale);
    await pressSend(locale);
    expect(await screen.findByText(m.campaigns.errors.nobodyLeft)).toBeTruthy();
    expect(screen.queryByText(m.campaigns.errors.sendStalled)).toBeNull(); // "continue with the rest"
    expect(screen.queryByText(m.campaigns.editor.confirmSendTitle)).toBeNull();
    expect(api.apiPost).not.toHaveBeenCalled();
  });

  it('without the number there is no dialog, and the page says why', async () => {
    audience = null;
    show('en');
    await pressSend('en');
    expect(await screen.findByText(en.campaigns.editor.audienceLoadFailed)).toBeTruthy();
    expect(screen.queryByText(en.campaigns.editor.confirmSendTitle)).toBeNull();
  });

  it('a campaign that never started names the whole list, as before', async () => {
    campaign.lastError = null;
    audience = { ...audience, left: 120 };
    show('en');
    await pressSend('en');
    expect(await screen.findByText(/This will send to 120 people right now/)).toBeTruthy();
  });
});

describe('the list of recipients', () => {
  it('a refused request is an error with a retry, never "no recipients yet"', async () => {
    campaign.status = 'sent';
    campaign.lastError = null;
    let refused = true;
    api.apiGet.mockImplementation(async (url: string) => {
      if (url.includes('/audience')) return { data: audience, error: null };
      if (url.includes('/recipients'))
        return refused
          ? { data: null, error: { status: 429, code: 'RATE_LIMITED', message: 'slow down' } }
          : { data: { recipients: [], nextCursor: null }, error: null };
      return { data: { campaign, statusCounts: null, hasSendHistory: true }, error: null };
    });
    show('ar');
    expect(await screen.findByText('slow down')).toBeTruthy();
    expect(screen.queryByText(ar.campaigns.detail.noRecipients)).toBeNull();

    refused = false;
    fireEvent.click(screen.getByRole('button', { name: ar.components.errorState.defaultRetry }));
    expect(await screen.findByText(ar.campaigns.detail.noRecipients)).toBeTruthy();
    expect(screen.queryByText('slow down')).toBeNull();
  });

  it.each([
    ['en', en],
    ['ar', ar],
  ] as const)('%s: says in words why someone did not get the mail', async (locale, m) => {
    campaign.status = 'sent';
    campaign.lastError = null;
    const row = (id: string, error: string) => ({
      id,
      email: `${id}@example.test`,
      locale: 'ar',
      status: 'failed',
      error,
      sentAt: null,
      unsubscribedAt: null,
    });
    recipients = [
      row('a', 'SEND_OUTCOME_UNKNOWN'),
      row('b', 'SEND_STARTED'),
      row('c', 'Mailbox unavailable'),
    ];
    show(locale);
    expect(await screen.findByText(m.campaigns.recipientReason.outcomeUnknown)).toBeTruthy();
    expect(screen.getByText(m.campaigns.recipientReason.sendStarted)).toBeTruthy();
    expect(screen.getByText(m.campaigns.recipientReason.notSent)).toBeTruthy();
    expect(screen.getByText('Mailbox unavailable').getAttribute('dir')).toBe('ltr');
    expect(document.body.textContent).not.toMatch(/SEND_/);
  });
});
