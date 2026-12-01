// @vitest-environment jsdom
/**
 * Checkout sends the affiliate code with the order ONLY while the shopper's recorded choice is Accept (Ruling
 * CONSENT-AFFILIATE-1). The code reaches checkout through the consent-safe store #1225 defines: held in memory until Accept,
 * then the `affiliate_ref` cookie. No answer / Reject = nothing stored, nothing sent. The server is the real gate (it re-checks
 * the code against the store); this pins the client half: before the fix `affiliateRef` was never sent at all.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

const st = vi.hoisted(() => ({ search: '?ref=ABC123' }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(st.search) }));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1' } }),
}));
vi.mock('../../apps/web/src/lib/api', () => ({ API_URL: 'https://api.test/api/v1' }));

import { ConsentProvider, useConsent } from '../../apps/web/src/contexts/ConsentContext';
import { AffiliateTracker } from '../../apps/web/src/components/AffiliateTracker';
import {
  __resetPendingAffiliateRef,
  consentedAffiliateRef,
} from '../../apps/web/src/lib/affiliate-referral';

const fetchMock = vi.fn(async () => ({ ok: true }));
const wipe = () =>
  document.cookie
    .split(';')
    .map(c => c.trim().split('=')[0])
    .filter(Boolean)
    .forEach(n => (document.cookie = `${n}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`));
const consentCookie = (marketing: boolean) =>
  (document.cookie = `force-cookie-consent=${encodeURIComponent(
    JSON.stringify({ marketing, v: 1, ts: '2026-12-01T00:00:00.000Z' })
  )}; path=/`);

let accept: () => void = () => {};
let reject: () => void = () => {};
function Probe() {
  const { setConsent } = useConsent();
  accept = () => setConsent({ marketing: true });
  reject = () => setConsent({ marketing: false });
  return null;
}
const mount = (initial: { marketing: boolean; v: 1; ts: string } | null) =>
  render(
    <ConsentProvider initialConsent={initial}>
      <AffiliateTracker />
      <Probe />
    </ConsentProvider>
  );

beforeEach(() => {
  vi.useFakeTimers(); // setConsent's reload is deferred one tick: it never runs here
  wipe();
  __resetPendingAffiliateRef();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  st.search = '?ref=ABC123';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  wipe();
});

describe('consentedAffiliateRef (what checkout sends as affiliateRef)', () => {
  it('lands with ?ref and has not answered: nothing is stored, nothing would be sent', () => {
    mount(null);
    expect(document.cookie).not.toContain('affiliate_ref');
    expect(consentedAffiliateRef()).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accept AFTER landing: the code held in memory becomes the cookie and is sent at checkout', () => {
    const { rerender } = mount(null);
    st.search = ''; // the shopper clicked through; ?ref is gone
    rerender(
      <ConsentProvider initialConsent={null}>
        <AffiliateTracker />
        <Probe />
      </ConsentProvider>
    );
    expect(consentedAffiliateRef()).toBeUndefined(); // still undecided
    accept();
    expect(consentedAffiliateRef()).toBe('ABC123');
  });

  it('accept at once on the landing page: the code is sent at checkout', () => {
    mount({ marketing: true, v: 1, ts: 'x' });
    consentCookie(true);
    expect(consentedAffiliateRef()).toBe('ABC123');
  });

  it('reject after landing: nothing is stored beyond the page and nothing is sent', () => {
    mount(null);
    reject();
    expect(document.cookie).not.toContain('affiliate_ref');
    expect(consentedAffiliateRef()).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a leftover affiliate cookie (older build) is NOT sent while the shopper is undecided or rejected', () => {
    document.cookie = 'affiliate_ref=OLD1; path=/';
    expect(consentedAffiliateRef()).toBeUndefined(); // no answer
    consentCookie(false);
    expect(consentedAffiliateRef()).toBeUndefined(); // rejected
    consentCookie(true);
    expect(consentedAffiliateRef()).toBe('OLD1'); // accepted
  });

  it('an absurdly long cookie value is dropped (the server would ignore it anyway)', () => {
    consentCookie(true);
    document.cookie = `affiliate_ref=${'x'.repeat(65)}; path=/`;
    expect(consentedAffiliateRef()).toBeUndefined();
  });
});

describe('wiring: checkout passes it, the quote does not', () => {
  const read = (p: string) => readFileSync(path.join(process.cwd(), 'apps/web/src', p), 'utf8');
  it('CheckoutClient sends affiliateRef from consentedAffiliateRef() on createOrder only', () => {
    const src = read('app/checkout/CheckoutClient.tsx');
    expect(src).toContain('affiliateRef: consentedAffiliateRef()');
    expect(src.match(/consentedAffiliateRef\(\)/g)).toHaveLength(1);
    expect(read('lib/checkout-quote.ts')).not.toMatch(/affiliate/i);
  });
});
