// @vitest-environment jsdom
/** Question 108 (GROUP-A-1222): a small "install the app" message, only for a shop that switched it on. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ store: {} as Record<string, unknown>, path: '/ar', decided: true }));
vi.mock('../contexts/ConsentContext', () => ({
  useConsent: () => ({ hasDecided: m.decided }),
}));
vi.mock('../contexts/StoreContext', () => ({ useStore: () => ({ store: m.store }) }));
vi.mock('../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (_en: string, ar: string) => ar }),
}));
vi.mock('next/navigation', () => ({ usePathname: () => m.path }));

import { InstallAppMessage, installMessage } from './InstallAppMessage';

const on = { name: 'Nour', pwaEnabled: true, pwaSettings: { installMessageEnabled: true } };
const offer = () => {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: vi.fn(async () => undefined),
  });
  act(() => void window.dispatchEvent(event));
  return event;
};

beforeEach(() => {
  m.store = on;
  m.path = '/ar';
  m.decided = true;
  localStorage.clear();
  installMessage.dismissed = false;
  window.matchMedia = vi.fn(() => ({ matches: false })) as never;
});
afterEach(cleanup);

describe('install-the-app message', () => {
  it('shows when the browser offers to install, and "add" asks the browser', () => {
    render(<InstallAppMessage />);
    const event = offer();
    expect(event.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByText('ضيفه'));
    expect(event.prompt).toHaveBeenCalled();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it.each([
    ['an existing shop, never switched on', { ...on, pwaSettings: { installPromptEnabled: true } }],
    ['the phone app off', { ...on, pwaEnabled: false }],
    ['the platform feature off for the shop', { ...on, enabledFeatures: ['reviews'] }],
  ])('stays away and leaves the browser offer alone: %s', (_why, store) => {
    m.store = store;
    render(<InstallAppMessage />);
    expect(offer().defaultPrevented).toBe(false);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it.each(['/ar/products/ring', '/products/ring', '/en/bundles/set', '/ar/looks/a/b', '/ar/cart'])(
    'never sits over a buy button: %s',
    path => {
      m.path = path;
      render(<InstallAppMessage />);
      offer();
      expect(screen.queryByRole('region')).toBeNull();
    }
  );

  it('waits for the cookie notice to be answered, so it never covers its buttons', () => {
    m.decided = false;
    const view = render(<InstallAppMessage />);
    offer();
    expect(screen.queryByRole('region')).toBeNull();
    m.decided = true;
    view.rerender(<InstallAppMessage />);
    expect(screen.getByRole('region')).toBeTruthy();
  });

  it('the product list still shows it', () => {
    m.path = '/ar/products';
    render(<InstallAppMessage />);
    offer();
    expect(screen.getByRole('region')).toBeTruthy();
  });

  it('a computer is not told about a home screen', () => {
    window.matchMedia = vi.fn((q: string) => ({ matches: q === '(pointer: fine)' })) as never;
    render(<InstallAppMessage />);
    offer();
    const text = screen.getByRole('region').textContent ?? '';
    expect(text).toContain('ثبّت Nour على جهازك');
    expect(text).not.toContain('موبايلك');
  });

  it('never covers the checkout, and "not now" holds, with nothing stored', () => {
    m.path = '/ar/checkout';
    const { unmount } = render(<InstallAppMessage />);
    offer();
    expect(screen.queryByRole('region')).toBeNull();
    unmount();
    m.path = '/ar';
    const second = render(<InstallAppMessage />);
    offer();
    fireEvent.click(screen.getByText('بعدين'));
    second.unmount();
    render(<InstallAppMessage />);
    offer();
    expect(screen.queryByRole('region')).toBeNull();
    expect(localStorage.length).toBe(0);
  });
});
