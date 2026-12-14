// @vitest-environment jsdom
/** Order alerts after «متجرك اتنشر»: the button where the browser can do it, the home-screen step on iPhone, nothing otherwise. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({
  useT: (ns?: string) => (key: string) => `${ns ? `${ns}.` : ''}${key}`,
}));
vi.mock('@/components/EnableOrderAlertsButton', () => ({
  EnableOrderAlertsButton: () => <button type="button">alerts-button</button>,
}));

import { PublishedAlerts } from './PublishedAlerts';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';

function env(o: { ua?: string; notification?: boolean; standalone?: boolean }) {
  vi.stubGlobal('navigator', {
    userAgent: o.ua ?? 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile',
    platform: 'Linux',
    maxTouchPoints: 5,
    standalone: o.standalone ?? false,
  });
  vi.stubGlobal(
    'matchMedia',
    () => ({ matches: o.standalone === true }) as unknown as MediaQueryList
  );
  if (o.notification === false) vi.stubGlobal('Notification', undefined);
  else vi.stubGlobal('Notification', { permission: 'default' });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PublishedAlerts', () => {
  it('offers the alert button where the browser has notifications', async () => {
    env({});
    render(<PublishedAlerts />);
    expect(await screen.findByText('alerts-button')).toBeTruthy();
  });

  it('explains the home-screen step on an iPhone that has not installed the app', () => {
    env({ ua: IPHONE_UA, notification: false });
    render(<PublishedAlerts />);
    expect(screen.getByText('onboarding.flow.live.alertsIphoneStep2')).toBeTruthy();
    expect(screen.queryByText('alerts-button')).toBeNull();
  });

  it('offers the button on an iPhone once the app is on the home screen', async () => {
    env({ ua: IPHONE_UA, standalone: true });
    render(<PublishedAlerts />);
    expect(await screen.findByText('alerts-button')).toBeTruthy();
  });

  it('shows nothing where the browser has no notifications and it is not an iPhone', () => {
    env({ notification: false });
    const { container } = render(<PublishedAlerts />);
    expect(container.innerHTML).toBe('');
  });
});
