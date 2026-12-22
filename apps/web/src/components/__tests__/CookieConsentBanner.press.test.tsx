// @vitest-environment jsdom
/**
 * The cookie bar mounts late (fonts ready, or 1.2 s). A tap that began before it appeared belongs to what was under the
 * finger then (seen on a phone: "Sign in" turned into "Reject all"), so it must not record a consent.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const setConsent = vi.fn();
vi.mock('../../contexts/ConsentContext', () => ({
  useConsent: () => ({ hasDecided: false, setConsent, openPreferences: vi.fn() }),
}));
vi.mock('../../contexts/LanguageContext', () => ({ useLanguage: () => ({ isRtl: false }) }));
vi.mock('../../contexts/StoreContext', () => ({ useStoreUrl: () => (p: string) => p }));
vi.mock('../StoreLink', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { CookieConsentBanner } from '../CookieConsentBanner';

let fontsLoaded: () => void;
beforeEach(() => {
  setConsent.mockClear();
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { ready: new Promise<void>(r => (fontsLoaded = r)) },
  });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, 'fonts');
});

const show = async () => {
  await act(async () => fontsLoaded());
  return document.querySelector<HTMLElement>('[data-consent="reject"]')!;
};

describe('a press that began before the cookie bar appeared', () => {
  it('does not click it', async () => {
    render(<CookieConsentBanner />);
    fireEvent.pointerDown(document.body);
    const reject = await show();
    fireEvent.click(reject, { detail: 1 });
    expect(setConsent).not.toHaveBeenCalled();
  });

  it('the next tap on the bar counts', async () => {
    render(<CookieConsentBanner />);
    fireEvent.pointerDown(document.body);
    const reject = await show();
    fireEvent.click(reject, { detail: 1 });
    fireEvent.pointerDown(reject);
    fireEvent.click(reject, { detail: 1 });
    expect(setConsent).toHaveBeenCalledTimes(1);
    expect(setConsent).toHaveBeenCalledWith({ marketing: false });
  });

  it('is covered against pointers for half a second after it appears', async () => {
    vi.useFakeTimers();
    render(<CookieConsentBanner />);
    await show();
    const cover = () => document.querySelector('[data-cookie-arming]');
    expect(cover()).not.toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(499));
    expect(cover()).not.toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(cover()).toBeNull();
    vi.useRealTimers();
  });

  it('does not click it when the finger went down on the cover and lifts after it is gone', async () => {
    vi.useFakeTimers();
    render(<CookieConsentBanner />);
    const reject = await show();
    fireEvent.pointerDown(document.querySelector('[data-cookie-arming]')!);
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(document.querySelector('[data-cookie-arming]')).toBeNull();
    fireEvent.click(reject, { detail: 1 });
    expect(setConsent).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('asks for room below the page while it shows, and gives it back', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(79);
    const view = render(<CookieConsentBanner />);
    await show();
    const root = document.documentElement;
    expect(root.hasAttribute('data-cookie-bar')).toBe(true);
    expect(root.style.getPropertyValue('--cookie-bar-h')).toBe('79px');
    view.unmount();
    expect(root.hasAttribute('data-cookie-bar')).toBe(false);
    expect(root.style.getPropertyValue('--cookie-bar-h')).toBe('');
    height.mockRestore();
  });

  it('a keyboard click still counts, from the start', async () => {
    render(<CookieConsentBanner />);
    fireEvent.pointerDown(document.body);
    await show();
    fireEvent.click(screen.getByRole('dialog').querySelector('[data-consent="accept"]')!);
    expect(setConsent).toHaveBeenCalledWith({ marketing: true });
  });
});
