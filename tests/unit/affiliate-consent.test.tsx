// @vitest-environment jsdom
/**
 * Ruling CONSENT-AFFILIATE-1 (Ahmad 2026-11-30: "only after Accept"): the affiliate_ref cookie and the click report are
 * written ONLY while marketing consent is granted; a code seen earlier is held in memory and written on Accept;
 * withdrawing removes the cookie. Same rule for the platform PostHog: Reject leaves nothing on the device and makes no
 * network call. Each test fails on the old code (which set the cookie on arrival with no consent check).
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

const st = vi.hoisted(() => ({
  consent: null as null | { marketing: boolean; v: 1 },
  search: '',
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(st.search),
}));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1' } }),
}));
vi.mock('../../apps/web/src/contexts/ConsentContext', () => ({
  useConsent: () => ({ consent: st.consent }),
}));
vi.mock('../../apps/web/src/lib/api', () => ({
  API_URL: 'https://api.test/api/v1',
  api: { getSessionId: () => 'visitor-1' },
}));

import { AffiliateTracker } from '../../apps/web/src/components/AffiliateTracker';
import { __resetPendingAffiliateRef } from '../../apps/web/src/lib/affiliate-referral';
import { purgePostHogStorage } from '../../apps/web/src/lib/posthog-purge';

/** jsdom here has no usable Storage: a small in-memory one (length / key work like the real thing). */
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

const fetchMock = vi.fn(async () => ({ ok: true }));
const cookie = () =>
  document.cookie
    .split(';')
    .map(c => c.trim())
    .find(c => c.startsWith('affiliate_ref='));
const wipe = () =>
  document.cookie
    .split(';')
    .map(c => c.trim().split('=')[0])
    .filter(Boolean)
    .forEach(n => (document.cookie = `${n}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`));

beforeEach(() => {
  vi.stubGlobal('localStorage', memStorage());
  vi.stubGlobal('sessionStorage', memStorage());
  wipe();
  __resetPendingAffiliateRef();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  st.consent = null;
  st.search = '?ref=ABC123';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  wipe();
});

describe('affiliate_ref follows the marketing consent', () => {
  it('Reject: no cookie, no click report', () => {
    st.consent = { marketing: false, v: 1 };
    render(<AffiliateTracker />);
    expect(cookie()).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no choice yet: no cookie, no storage, no click report', () => {
    render(<AffiliateTracker />);
    expect(cookie()).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });

  it('Accept: cookie holds the code for 30 days and the click is reported once', () => {
    st.consent = { marketing: true, v: 1 };
    const setter = vi.spyOn(document, 'cookie', 'set');
    render(<AffiliateTracker />);
    expect(cookie()).toBe('affiliate_ref=ABC123');
    const written = String(
      setter.mock.calls.find(c => String(c[0]).startsWith('affiliate_ref='))![0]
    );
    const exp = Date.parse(/expires=([^;]+)/.exec(written)![1]);
    expect(Math.round((exp - Date.now()) / 86_400_000)).toBe(30);
    expect(written).toContain('SameSite=Lax');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      'https://api.test/api/v1/public/store-1/affiliates/track?ref=ABC123'
    );
    // the visitor id the order is sent with, so that the server can tell whose click this was
    expect((fetchMock.mock.calls as unknown[][])[0][1]).toMatchObject({
      headers: { 'X-Session-ID': 'visitor-1' },
    });
    setter.mockRestore();
  });

  it('?ref seen first, Accept later in the same visit (even after the URL lost ?ref): written then, nothing before', () => {
    const { rerender } = render(<AffiliateTracker />);
    expect(cookie()).toBeUndefined();
    expect(localStorage.length + sessionStorage.length).toBe(0);
    st.search = ''; // the shopper clicked on; ?ref is gone from the URL
    rerender(<AffiliateTracker />);
    expect(cookie()).toBeUndefined();
    st.consent = { marketing: true, v: 1 }; // Accept
    rerender(<AffiliateTracker />);
    expect(cookie()).toBe('affiliate_ref=ABC123');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('withdrawal removes the cookie', () => {
    st.consent = { marketing: true, v: 1 };
    const { rerender } = render(<AffiliateTracker />);
    expect(cookie()).toBeTruthy();
    st.consent = { marketing: false, v: 1 };
    st.search = '';
    rerender(<AffiliateTracker />);
    expect(cookie()).toBeUndefined();
  });

  it('an existing cookie keeps its first code (no second report)', () => {
    st.consent = { marketing: true, v: 1 };
    document.cookie = 'affiliate_ref=FIRST; path=/';
    render(<AffiliateTracker />);
    expect(cookie()).toBe('affiliate_ref=FIRST');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('platform PostHog leaves nothing on the device without consent', () => {
  it('purgePostHogStorage removes the ph_ cookie and ph_ localStorage keys, and nothing else', () => {
    document.cookie = 'ph_phc_x_posthog=%7B%7D; path=/';
    document.cookie = 'force-language=ar; path=/';
    localStorage.setItem('ph_phc_x_posthog', '{}');
    localStorage.setItem('sessionId', 'keep');
    purgePostHogStorage();
    expect(document.cookie).not.toContain('ph_');
    expect(document.cookie).toContain('force-language=ar');
    expect(localStorage.getItem('ph_phc_x_posthog')).toBeNull();
    expect(localStorage.getItem('sessionId')).toBe('keep');
  });
});
