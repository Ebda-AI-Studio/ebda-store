// @vitest-environment jsdom
/**
 * The first Accept reloads the page (ConsentContext.setConsent), which wipes the in-memory affiliate code. So the code
 * seen earlier in the visit must be written inside the Accept handler, BEFORE the reload (Ruling CONSENT-AFFILIATE-1):
 * nothing stored before Accept, cookie + one keepalive click report right at Accept, even after the URL lost ?ref.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

const st = vi.hoisted(() => ({ search: '?ref=ABC123' }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(st.search) }));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1' } }),
}));
vi.mock('../../apps/web/src/lib/api', () => ({
  API_URL: 'https://api.test/api/v1',
  api: { getSessionId: () => 'visitor-1' },
}));

import { ConsentProvider, useConsent } from '../../apps/web/src/contexts/ConsentContext';
import { AffiliateTracker } from '../../apps/web/src/components/AffiliateTracker';
import { __resetPendingAffiliateRef } from '../../apps/web/src/lib/affiliate-referral';

const fetchMock = vi.fn(async () => ({ ok: true }));
const wipe = () =>
  document.cookie
    .split(';')
    .map(c => c.trim().split('=')[0])
    .filter(Boolean)
    .forEach(n => (document.cookie = `${n}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`));
const aff = () =>
  document.cookie
    .split(';')
    .map(c => c.trim())
    .find(c => c.startsWith('affiliate_ref='));

let accept: () => void = () => {};
function Probe() {
  const { setConsent } = useConsent();
  accept = () => setConsent({ marketing: true });
  return null;
}

beforeEach(() => {
  vi.useFakeTimers(); // the reload is deferred one tick: we look BEFORE it runs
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

describe('Accept after an in-app navigation (the reload path)', () => {
  it('writes the remembered code at Accept, before the reload, and reports the click once with keepalive', () => {
    const { rerender } = render(
      <ConsentProvider initialConsent={null}>
        <AffiliateTracker />
        <Probe />
      </ConsentProvider>
    );
    expect(aff()).toBeUndefined();
    st.search = ''; // the shopper clicked through; ?ref is gone, so the reload could not bring it back
    rerender(
      <ConsentProvider initialConsent={null}>
        <AffiliateTracker />
        <Probe />
      </ConsentProvider>
    );
    expect(aff()).toBeUndefined();
    // Called OUTSIDE act: React has not re-rendered, so the tracker's own effect cannot be what writes the cookie. The
    // reload that follows wipes memory, so the write must already be done by the Accept handler itself.
    accept(); // the reload timer has NOT run yet
    expect(aff()).toBe('affiliate_ref=ABC123');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      keepalive: true,
      headers: { 'X-Session-ID': 'visitor-1' },
    });
  });
});
