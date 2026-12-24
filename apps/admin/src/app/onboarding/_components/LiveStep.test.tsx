// @vitest-environment jsdom
/** B2.5: a four-row launch checklist with edit links, publish allowed with 0 products, then the link as the main object. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const apiPost = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ apiPost }));
const locale = vi.hoisted(() => ({ value: 'en' }));
vi.mock('next-intl', () => ({ useLocale: () => locale.value }));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock('@/i18n/useT', () => ({
  useT: (ns?: string) => (key: string, params?: object) =>
    `${ns ? `${ns}.` : ''}${key}${params ? JSON.stringify(params) : ''}`,
}));

vi.mock('@/components/EnableOrderAlertsButton', () => ({
  EnableOrderAlertsButton: () => <button type="button">order-alerts-button</button>,
}));

import { LiveStep } from './LiveStep';
import type { DeliveryChoice } from './types';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  locale.value = 'en';
});

const store = {
  id: 's1',
  name: 'Mona Shop',
  slug: 'mona',
  status: 'inactive' as const,
  template: 'qamar',
  look: 'qamar.lookbook',
  host: 'mona.ebda.app',
  url: 'https://mona.ebda.app',
  planCode: 'growth',
};

function setup(
  over: {
    productCount?: number;
    paymentDone?: boolean;
    storeName?: string;
    delivery?: DeliveryChoice;
  } = {}
) {
  const onEdit = vi.fn();
  const onDeliveryMissing = vi.fn();
  render(
    <LiveStep
      delivery={over.delivery ?? { mode: 'free' }}
      onDeliveryMissing={onDeliveryMissing}
      store={{ ...store, name: over.storeName ?? store.name }}
      productCount={over.productCount ?? 2}
      paymentDone={over.paymentDone ?? true}
      onBack={vi.fn()}
      onEdit={onEdit}
      onGoToBilling={vi.fn()}
    />
  );
  return { onEdit, onDeliveryMissing };
}
const published = () =>
  apiPost.mockResolvedValue({
    data: { store: { id: 's1', name: store.name, host: store.host, url: store.url } },
    error: null,
  });

describe('LiveStep checklist', () => {
  it('has five rows: name, look, products, payment, delivery, each with an edit link that jumps to its step', () => {
    const { onEdit } = setup();
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(5);
    expect(rows.every(r => r.getAttribute('data-done') === 'true')).toBe(true);
    const targets = ['store', 'template', 'product', 'payment', 'delivery'];
    rows.forEach((row, i) => {
      fireEvent.click(within(row).getByRole('button', { name: /onboarding\.flow\.live\.edit/ }));
      expect(onEdit).toHaveBeenLastCalledWith(targets[i]);
    });
    expect(onEdit).toHaveBeenCalledTimes(5);
    expect(rows[0]!.className).toContain('min-h-12');
  });

  it('with no products the row says the store publishes empty, and publishing is still allowed', async () => {
    setup({ productCount: 0 });
    const row = screen.getAllByRole('listitem')[2]!;
    expect(row.getAttribute('data-done')).toBe('false');
    expect(row.textContent).toContain('onboarding.flow.live.noProducts');
    published();
    const publish = screen.getByRole('button', {
      name: 'onboarding.flow.live.publish',
    }) as HTMLButtonElement;
    expect(publish.disabled).toBe(false);
    fireEvent.click(publish);
    expect(await screen.findByText('onboarding.flow.live.doneTitle')).toBeTruthy();
    expect(apiPost).toHaveBeenCalledWith('/api/v1/onboarding/stores/s1/go-live');
  });

  it('after publishing the store link is the hero of the screen: large, not boxed (row 820, B2.5)', async () => {
    setup({ productCount: 0 });
    published();
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.live.publish' }));
    await screen.findByText('onboarding.flow.live.doneTitle');
    const link = screen.getByTestId('live-link');
    expect(link.className).toContain('text-2xl');
    expect(link.parentElement!.className).not.toContain('border ');
  });

  it('after publishing it offers the order-alerts button, and the iPhone step only on an iPhone (row 3245)', async () => {
    const ua = vi.spyOn(window.navigator, 'userAgent', 'get');
    try {
      ua.mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/120');
      setup();
      // nothing about alerts while the shop is still a checklist
      expect(screen.queryByTestId('live-order-alerts')).toBeNull();
      published();
      fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.live.publish' }));
      await screen.findByText('onboarding.flow.live.doneTitle');
      expect(
        within(screen.getByTestId('live-order-alerts')).getByText('order-alerts-button')
      ).toBeTruthy();
      expect(screen.queryByTestId('live-iphone-step')).toBeNull();
      cleanup();

      ua.mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1');
      setup();
      published();
      fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.live.publish' }));
      await screen.findByText('onboarding.flow.live.doneTitle');
      const step = await screen.findByTestId('live-iphone-step');
      expect(step.textContent).toContain('onboarding.flow.live.iphoneStep');
      // the host comes from the brand file, never typed into the message
      expect(step.textContent).toContain('"host":"orders.ebda.app"');
    } finally {
      ua.mockRestore();
    }
  });

  it('an iPad (a Mac with a touch screen) sees the step; an app already opened from the Home Screen does not', async () => {
    const ua = vi.spyOn(window.navigator, 'userAgent', 'get');
    // jsdom has no maxTouchPoints: define it for the test
    Object.defineProperty(window.navigator, 'maxTouchPoints', { value: 5, configurable: true });
    try {
      ua.mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15');
      setup();
      published();
      fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.live.publish' }));
      await screen.findByText('onboarding.flow.live.doneTitle');
      expect(await screen.findByTestId('live-iphone-step')).toBeTruthy();
      cleanup();

      Object.defineProperty(window.navigator, 'standalone', { value: true, configurable: true });
      setup();
      published();
      fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.live.publish' }));
      await screen.findByText('onboarding.flow.live.doneTitle');
      expect(screen.queryByTestId('live-iphone-step')).toBeNull();
    } finally {
      delete (window.navigator as unknown as { standalone?: boolean }).standalone;
      delete (window.navigator as unknown as { maxTouchPoints?: number }).maxTouchPoints;
      ua.mockRestore();
    }
  });

  it('an unset payment row is not done', () => {
    setup({ paymentDone: false });
    expect(screen.getAllByRole('listitem')[3]!.getAttribute('data-done')).toBe('false');
  });

  it('without a delivery price the row says so and its button leads to the question', () => {
    const { onEdit } = setup({ delivery: { mode: 'none' } });
    const row = screen.getAllByRole('listitem')[4]!;
    expect(row.getAttribute('data-done')).toBe('false');
    expect(row.textContent).toContain('onboarding.flow.live.deliveryMissing');
    fireEvent.click(within(row).getByRole('button', { name: 'onboarding.flow.live.setDelivery' }));
    expect(onEdit).toHaveBeenCalledWith('delivery');
  });

  it('a refusal for the missing price shows the server sentence and leads to the question, never the general error', async () => {
    const { onEdit, onDeliveryMissing } = setup({ delivery: { mode: 'custom' } });
    apiPost.mockResolvedValue({
      data: null,
      error: { status: 400, code: 'DELIVERY_PRICE_REQUIRED', message: 'حدد سعر التوصيل' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.live.publish' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('حدد سعر التوصيل');
    expect(alert.textContent).not.toContain('publishFailed');
    expect(onDeliveryMissing).toHaveBeenCalled();
    fireEvent.click(
      within(alert).getByRole('button', { name: 'onboarding.flow.live.setDelivery' })
    );
    expect(onEdit).toHaveBeenCalledWith('delivery');
  });
});

describe('LiveStep after publish', () => {
  async function publish() {
    setup();
    published();
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.live.publish' }));
    await screen.findByText('onboarding.flow.live.doneTitle');
  }

  it('shows the title, the link as the main object (bdi dir=ltr), exactly one gold button and two outline ones', async () => {
    await publish();
    expect(
      screen.getByRole('heading', { name: 'onboarding.flow.live.doneTitle' }).className
    ).toContain('text-3xl');
    const link = screen.getByText('mona.ebda.app');
    expect(link.tagName).toBe('BDI');
    expect(link.getAttribute('dir')).toBe('ltr');
    expect(link.className).toContain('text-2xl');
    const dash = screen.getByRole('link', { name: 'onboarding.flow.live.dashboard' });
    expect(dash.getAttribute('href')).toBe('/stores/s1');
    expect(dash.className).toContain('bg-primary');
    const visit = screen.getByRole('link', { name: 'onboarding.flow.live.visit' });
    const wa = screen.getByRole('link', { name: 'onboarding.flow.live.whatsapp' });
    expect(visit.className).toContain('border-input');
    expect(wa.className).toContain('border-input');
    // One gold: nothing else on the screen is a filled primary.
    const gold = [...document.querySelectorAll('a,button')].filter(e =>
      /(^|\s)bg-primary(\s|$)/.test(e.className)
    );
    expect(gold).toHaveLength(1);
    expect(document.querySelector('canvas,img,[data-confetti]')).toBeNull();
  });

  it('the WhatsApp message follows the UI language and is percent-encoded (Arabic store name)', async () => {
    locale.value = 'ar';
    setup({ storeName: 'متجر منى' });
    apiPost.mockResolvedValue({
      data: { store: { id: 's1', name: 'متجر منى', host: store.host, url: store.url } },
      error: null,
    });
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.flow.live.publish' }));
    await screen.findByText('onboarding.flow.live.doneTitle');
    const href = screen
      .getByRole('link', { name: 'onboarding.flow.live.whatsapp' })
      .getAttribute('href')!;
    expect(href.startsWith('https://wa.me/?text=')).toBe(true);
    const text = decodeURIComponent(href.slice('https://wa.me/?text='.length));
    expect(text).toContain('متجري الجديد «متجر منى»');
    expect(text).toContain('https://mona.ebda.app');
    expect(href).not.toMatch(/[^\x00-\x7f]/);
  });

  it('Copy link copies the URL, turns to "Copied" with a check, and back after 2 s', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await publish();
    vi.useFakeTimers();
    const copy = screen.getByRole('button', { name: 'onboarding.flow.live.copy' });
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(writeText).toHaveBeenCalledWith('https://mona.ebda.app');
    const done = screen.getByRole('button', { name: 'onboarding.flow.live.copied' });
    expect(done.querySelector('svg')).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByRole('button', { name: 'onboarding.flow.live.copy' })).toBeTruthy();
  });
});
