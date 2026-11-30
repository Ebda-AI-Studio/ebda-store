// @vitest-environment jsdom
/**
 * B5.3 preview space on the canvas: the fit readout + menu (fit never scrolls sideways, 100% scrolls inside
 * the canvas only), the loading skeleton, and the failure state with a working retry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { BUILDER_PROTOCOL, layoutToDefinition, resolveLayoutSettings } from '@ebda/shared';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('@/i18n/useT', () => ({
  useT: () => (k: string) => k,
}));

import { Canvas } from './Canvas';

const PREVIEW_TIMEOUT_MS = 20_000; // mirrors Canvas

const ORIGIN = 'https://shop.test';
let clientWidth = 1480;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => clientWidth,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(viewport: 'desktop' | 'mobile' = 'desktop') {
  const doc = layoutToDefinition(resolveLayoutSettings({}, 'qamar'));
  const r = render(
    <Canvas
      storefrontUrl={ORIGIN}
      token="t"
      viewport={viewport}
      selectedId={null}
      reloadKey={1}
      onMessage={() => {}}
      doc={doc}
    />
  );
  const win = () => (r.container.querySelector('iframe') as HTMLIFrameElement).contentWindow!;
  const ready = () =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: ORIGIN,
          source: win(),
          data: { protocol: BUILDER_PROTOCOL, type: 'ready' },
        })
      );
    });
  return { r, ready };
}
const region = () => screen.getByRole('region');

describe('fit readout', () => {
  it('reads the fit percent, and a 1480 px pane shows a 1280 page at 100% (cap, no upscaling)', () => {
    mount();
    expect(screen.getByTestId('canvas-zoom').textContent).toBe('100%');
  });

  it('shows the real scale when the pane is narrower than the page', () => {
    clientWidth = 832; // (832 - 32) / 1280 = 0.625
    mount();
    expect(screen.getByTestId('canvas-zoom').textContent).toBe('63%');
    clientWidth = 1480;
  });

  it('fit mode never scrolls sideways; 100% scrolls inside the canvas only', () => {
    clientWidth = 832;
    mount();
    expect(region().className).toContain('overflow-x-hidden');
    expect(region().className).not.toContain('overflow-x-auto');
    fireEvent.click(screen.getByTestId('zoom-100'));
    expect(region().className).toContain('overflow-x-auto');
    expect(region().dataset.zoom).toBe('100');
    expect(screen.getByTestId('canvas-zoom').textContent).toBe('100%');
    fireEvent.click(screen.getByTestId('zoom-fit'));
    expect(region().className).toContain('overflow-x-hidden');
    expect(screen.getByTestId('canvas-zoom').textContent).toBe('63%');
    clientWidth = 1480;
  });

  it('is a labelled group of two toggle buttons (Fit pressed by default), keyboard-operable', async () => {
    mount();
    const group = screen.getByRole('group');
    expect(group.getAttribute('aria-label')).toBe('zoomLabel');
    const [fit, full] = within(group).getAllByRole('button');
    expect(fit.textContent).toBe('zoomFit');
    expect(full.textContent).toBe('100%');
    expect(fit.getAttribute('aria-pressed')).toBe('true');
    expect(full.getAttribute('aria-pressed')).toBe('false');
    // plain buttons: reachable by Tab and activated by Enter / Space (native), no hidden popup
    expect(full.tabIndex).toBe(0);
    expect(screen.queryByRole('menu')).toBeNull();
    full.focus();
    fireEvent.click(full); // what Enter / Space dispatch on a native button
    expect(full.getAttribute('aria-pressed')).toBe('true');
    expect(fit.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(full);
  });
});

describe('preview loading and failure', () => {
  it('shows a status skeleton of the frame until the storefront is ready', () => {
    const { ready } = mount();
    const sk = screen.getByTestId('canvas-skeleton');
    expect(sk.getAttribute('role')).toBe('status');
    expect(sk.parentElement!.getAttribute('style')).toContain('width: 1280px');
    ready();
    expect(screen.queryByTestId('canvas-skeleton')).toBeNull();
    expect(screen.queryByTestId('canvas-failed')).toBeNull();
  });

  it('no ready within the timeout = failed, with the message and a Try again button', () => {
    mount();
    act(() => void vi.advanceTimersByTime(PREVIEW_TIMEOUT_MS + 1));
    expect(screen.getByTestId('canvas-failed').textContent).toContain('failed');
    expect(screen.queryByTestId('canvas-skeleton')).toBeNull();
  });

  it('Try again remounts the frame and shows the skeleton; a late ready clears everything', () => {
    const { r, ready } = mount();
    act(() => void vi.advanceTimersByTime(PREVIEW_TIMEOUT_MS + 1));
    const before = r.container.querySelector('iframe');
    fireEvent.click(screen.getByTestId('canvas-retry'));
    expect(r.container.querySelector('iframe')).not.toBe(before);
    // a cache-busting param on the retry URL; the first load has none
    expect(before!.getAttribute('src')).not.toContain('_retry');
    expect(r.container.querySelector('iframe')!.getAttribute('src')).toContain('_retry=1');
    expect(screen.getByTestId('canvas-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('canvas-failed')).toBeNull();
    ready();
    expect(screen.queryByTestId('canvas-skeleton')).toBeNull();
    act(() => void vi.advanceTimersByTime(PREVIEW_TIMEOUT_MS * 2));
    expect(screen.queryByTestId('canvas-failed')).toBeNull();
  });
});
