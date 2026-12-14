// @vitest-environment jsdom
/**
 * Ruling CONSENT-AFFILIATE-1: the purchase-pixel once-per-order marker is written to the device ONLY after Accept
 * (Reject or no choice: in-memory guard only), and a withdrawn choice removes it. The saved checkout form is an opt-in
 * box, default off: nothing is written unless it is ticked (source-pinned: the only writer sits under `if (saveInfo)`).
 * The marker tests fail on the old code, which wrote on any `track()` that found a pixel.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  firePurchasePixelOnce,
  hasPurchasePixelFired,
  PURCHASE_GUARD_KEY_PREFIX,
} from '../../apps/web/src/lib/purchase-pixel-guard';
import { purgePostHogStorage } from '../../apps/web/src/lib/posthog-purge';

function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: k => (m.has(k) ? m.get(k)! : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: k => void m.delete(k),
    clear: () => m.clear(),
    key: i => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  } as Storage;
}
const setConsent = (marketing: boolean | null) => {
  document.cookie = 'force-cookie-consent=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  if (marketing !== null)
    document.cookie = `force-cookie-consent=${encodeURIComponent(JSON.stringify({ marketing, v: 1 }))}; path=/`;
};

beforeEach(() => vi.stubGlobal('localStorage', memStorage()));
afterEach(() => {
  setConsent(null);
  vi.unstubAllGlobals();
});

describe('purchase-pixel marker follows the marketing consent', () => {
  it('Reject: a pixel fired, nothing written to the device', () => {
    setConsent(false);
    expect(firePurchasePixelOnce('o-reject', () => true)).toBe(true);
    expect(localStorage.length).toBe(0);
  });
  it('no choice: nothing written', () => {
    setConsent(null);
    firePurchasePixelOnce('o-none', () => true);
    expect(localStorage.length).toBe(0);
  });
  it('Accept: the marker is written, and a repeat does not fire again', () => {
    setConsent(true);
    expect(firePurchasePixelOnce('o-accept', () => true)).toBe(true);
    expect(localStorage.getItem(`${PURCHASE_GUARD_KEY_PREFIX}o-accept`)).not.toBeNull();
    expect(hasPurchasePixelFired('o-accept')).toBe(true);
    expect(firePurchasePixelOnce('o-accept', () => true)).toBe(false);
  });
  it('withdrawal removes the marker (and keeps unrelated keys)', () => {
    setConsent(true);
    firePurchasePixelOnce('o-w', () => true);
    localStorage.setItem('sessionId', 'keep');
    purgePostHogStorage();
    expect(localStorage.getItem(`${PURCHASE_GUARD_KEY_PREFIX}o-w`)).toBeNull();
    expect(localStorage.getItem('sessionId')).toBe('keep');
  });
});

describe('saved checkout form is opt-in (source-pinned)', () => {
  const root = path.resolve(__dirname, '../..');
  const checkout = readFileSync(
    path.join(root, 'apps/web/src/app/checkout/CheckoutClient.tsx'),
    'utf8'
  );
  it('the box starts unticked and the only writer is under `if (saveInfo)`; unticked placement clears the copy', () => {
    expect(checkout).toContain('const [saveInfo, setSaveInfo] = useState(false);');
    expect(checkout.match(/saveCheckoutInfo\(/g)?.length).toBe(1);
    expect(checkout).toMatch(/if \(saveInfo\) \{\s*saveCheckoutInfo\(/);
    expect(checkout).toMatch(/\} else \{\s*clearCheckoutInfo\(store\.id\);/);
  });
  it('nothing else in apps/web writes the key', () => {
    const lib = readFileSync(
      path.join(root, 'apps/web/src/app/checkout/_lib/savedCheckout.ts'),
      'utf8'
    );
    expect(lib.match(/setItem\(/g)?.length).toBe(1);
  });
});
