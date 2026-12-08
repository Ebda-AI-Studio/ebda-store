/**
 * Register row (after 751): withdrawing marketing consent left three PostHog sessionStorage keys in the tab
 * (ph_phc_<key>_session_registered_properties, ph_phc_<key>_window_id, ph_phc_<key>_posthog), even after a reload.
 * The purge must clear sessionStorage `ph_*` as well as the cookie and localStorage, and leave every other key alone.
 * Runs against an in-memory Window (the purge takes one), so it does not depend on the runtime's own storage globals.
 */
import { describe, expect, it } from 'vitest';
import { purgePostHogStorage } from '../../apps/web/src/lib/posthog-purge';

function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  } as Storage;
}

function fakeWindow() {
  const win = {
    location: { hostname: 'ameliaaurum.com' },
    document: { cookie: '' },
    localStorage: memStorage(),
    sessionStorage: memStorage(),
  };
  return win as unknown as Window & { localStorage: Storage; sessionStorage: Storage };
}

const KEY = 'phc_testkey';
const PH_SESSION = [
  `ph_${KEY}_session_registered_properties`,
  `ph_${KEY}_window_id`,
  `ph_${KEY}_posthog`,
];

describe('purgePostHogStorage covers sessionStorage', () => {
  it('removes every ph_* sessionStorage key and keeps unrelated ones', () => {
    const win = fakeWindow();
    for (const k of PH_SESSION) win.sessionStorage.setItem(k, '{"x":1}');
    win.sessionStorage.setItem('checkout-draft', 'keep');
    win.sessionStorage.setItem('not_ph_key', 'keep');
    purgePostHogStorage(win);
    for (const k of PH_SESSION) expect(win.sessionStorage.getItem(k), k).toBeNull();
    expect(win.sessionStorage.getItem('checkout-draft')).toBe('keep');
    expect(win.sessionStorage.getItem('not_ph_key')).toBe('keep');
  });

  it('still clears the localStorage ph_* keys and the purchase marker, and is safe with nothing stored', () => {
    const win = fakeWindow();
    win.localStorage.setItem(`ph_${KEY}_posthog`, 'x');
    win.localStorage.setItem('force:purchase-pixel-fired:42', '1');
    win.localStorage.setItem('keep', 'k');
    purgePostHogStorage(win);
    expect(win.localStorage.getItem(`ph_${KEY}_posthog`)).toBeNull();
    expect(win.localStorage.getItem('force:purchase-pixel-fired:42')).toBeNull();
    expect(win.localStorage.getItem('keep')).toBe('k');
    expect(() => purgePostHogStorage(fakeWindow())).not.toThrow();
  });
});
