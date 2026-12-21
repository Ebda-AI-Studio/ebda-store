// @vitest-environment jsdom
/** PostHog on storefronts: Reject (or no choice) never initialises it (no cookie, no storage, no network); a withdrawn Accept is purged. */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

const st = vi.hoisted(() => ({ consent: null as null | { marketing: boolean; v: 1 } }));
const ph = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn(), __loaded: false }));
vi.mock('posthog-js', () => ({ default: ph }));
vi.mock('@sentry/nextjs', () => ({ setTag: vi.fn(), setContext: vi.fn() }));
vi.mock('../../apps/web/src/contexts/ConsentContext', () => ({
  useConsent: () => ({ consent: st.consent }),
}));
// The provider waits for an idle page before loading; here that wait is immediate, so a negative case can wait past it.
vi.mock('../../apps/web/src/lib/client-telemetry', () => ({
  afterLoadIdle: (run: () => void) => void setTimeout(run, 0),
  withSentry: vi.fn(),
}));

/** Long enough for the idle wait and the library import to have run, had the provider asked for them. */
const settled = () => new Promise(r => setTimeout(r, 50));

/** The control of a negative case: with consent given, the same wait DOES see the start, so the wait was long enough. */
async function acceptAndExpectStart(view: ReturnType<typeof render>) {
  st.consent = { marketing: true, v: 1 };
  view.rerender(<PostHogProvider>x</PostHogProvider>);
  await settled();
  expect(ph.init).toHaveBeenCalledTimes(1);
}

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

import { PostHogProvider } from '../../apps/web/src/components/PostHogProvider';

beforeEach(() => {
  vi.stubGlobal('localStorage', memStorage());
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test');
  ph.init.mockClear();
  ph.__loaded = false;
  document.cookie = 'ph_phc_test_posthog=%7B%7D; path=/';
  localStorage.setItem('ph_phc_test_posthog', '{}');
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('PostHogProvider consent gate', () => {
  it('Reject: not initialised, and the ph_ cookie and key are removed', async () => {
    st.consent = { marketing: false, v: 1 };
    const view = render(<PostHogProvider>x</PostHogProvider>);
    await settled();
    expect(ph.init).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain('ph_');
    expect(localStorage.getItem('ph_phc_test_posthog')).toBeNull();
    await acceptAndExpectStart(view);
  });
  it('no choice yet: not initialised (nothing purged either: nothing was decided)', async () => {
    st.consent = null;
    const view = render(<PostHogProvider>x</PostHogProvider>);
    await settled();
    expect(ph.init).not.toHaveBeenCalled();
    await acceptAndExpectStart(view);
  });
  it('Accept: initialised once', async () => {
    st.consent = { marketing: true, v: 1 };
    render(<PostHogProvider>x</PostHogProvider>);
    // the library is downloaded once the page is idle (SCALE-31 B)
    await vi.waitFor(() => expect(ph.init).toHaveBeenCalledTimes(1));
    expect(document.cookie).toContain('ph_'); // not purged while consent stands
  });
});
