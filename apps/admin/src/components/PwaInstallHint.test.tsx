// @vitest-environment jsdom
/** The iPhone install hint: one page only (the dashboard of a shop), in its flow, never together with the cookie notice. */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createTracker } from '@ebda/shared/tracking-browser';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'ar' };
});

import { DISMISSED_KEY, PwaInstallHint } from './PwaInstallHint';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36';

const saved = new Map<string, string>();
const device = (ua: string) => vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);
const hint = () => screen.queryByTestId('pwa-install-hint');

beforeEach(() => {
  saved.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => void saved.set(k, v),
  });
  window.matchMedia = vi.fn().mockReturnValue({ matches: false });
});
afterEach(() => {
  cleanup();
  document.getElementById('ebda-consent')?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PwaInstallHint', () => {
  it('shows on an iPhone when no cookie notice is open, also for someone who never answered one', () => {
    device(IPHONE);
    expect(document.cookie).not.toContain('ebda_consent');
    render(<PwaInstallHint />);
    expect(hint()).not.toBeNull();
  });

  it('waits while the real cookie notice is open and follows its answer without a reload', () => {
    device(IPHONE);
    createTracker({}, window).showBanner(true);
    const notice = document.getElementById('ebda-consent')!;
    render(<PwaInstallHint />);
    expect(hint()).toBeNull();
    act(() => notice.querySelector('button')!.click());
    expect(document.getElementById('ebda-consent')).toBeNull();
    expect(hint()).not.toBeNull();
  });

  it('stays away on other phones, and where it was dismissed before under the existing key', () => {
    const ua = device(ANDROID);
    const { unmount } = render(<PwaInstallHint />);
    expect(hint()).toBeNull();
    unmount();
    ua.mockReturnValue(IPHONE);
    saved.set('admin-pwa-install-dismissed', '1');
    render(<PwaInstallHint />);
    expect(hint()).toBeNull();
  });

  it('is part of the page, not laid over it, and closes for good with a 44 px button', () => {
    device(IPHONE);
    const { unmount } = render(<PwaInstallHint />);
    expect(hint()!.className).not.toMatch(/\b(fixed|absolute|sticky)\b|z-\[/);
    const close = screen.getByRole('button', { name: 'dismiss' });
    expect(close.className).toMatch(/\bh-11\b/);
    expect(close.className).toMatch(/\bw-11\b/);
    fireEvent.click(close);
    expect(hint()).toBeNull();
    expect(saved.get(DISMISSED_KEY)).toBe('1');
    unmount();
    render(<PwaInstallHint />);
    expect(hint()).toBeNull();
  });

  it('is mounted by the dashboard page of a shop and by nothing else (not onboarding, sign-in, verify-email)', () => {
    const src = resolve(__dirname, '..');
    const users = (readdirSync(src, { recursive: true }) as string[])
      .filter(f => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))
      .filter(f => readFileSync(join(src, f), 'utf8').includes('<PwaInstallHint'));
    expect(users).toEqual(['app/stores/[id]/page.tsx']);
  });
});
