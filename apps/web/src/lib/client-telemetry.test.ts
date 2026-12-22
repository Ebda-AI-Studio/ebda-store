// @vitest-environment jsdom
/** SCALE-31 B: what goes wrong before Sentry has loaded is still sent, once. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const sdk = vi.hoisted(() => ({
  initSentry: vi.fn(),
  captureException: vi.fn(),
  captureRouterTransitionStart: vi.fn(),
}));
vi.mock('./sentry-client', () => sdk);

async function fresh() {
  vi.resetModules();
  return import('./client-telemetry');
}

describe('client telemetry before Sentry loads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN_WEB', 'https://public@example.invalid/1');
  });

  it('loads at once on an early error, sends it after init, and takes its own listener off', async () => {
    const { startSentry } = await fresh();
    startSentry();
    const error = new Error('early');
    window.dispatchEvent(new ErrorEvent('error', { error, message: 'early' }));
    await vi.waitFor(() => expect(sdk.captureException).toHaveBeenCalledWith(error));
    expect(sdk.initSentry.mock.invocationCallOrder[0]!).toBeLessThan(
      sdk.captureException.mock.invocationCallOrder[0]!
    );
    // ours is off, so the test listens itself: an error event nobody listens to fails the whole run as uncaught
    const own = vi.fn();
    window.addEventListener('error', own);
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('late'), message: 'late' }));
    window.removeEventListener('error', own);
    expect(own).toHaveBeenCalledTimes(1);
    expect(sdk.captureException).toHaveBeenCalledTimes(1);
  });

  it('loads on its own once the page is idle', async () => {
    const { startSentry } = await fresh();
    startSentry();
    expect(sdk.initSentry).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(sdk.initSentry).toHaveBeenCalledTimes(1));
  });

  it('does nothing without a DSN', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN_WEB', '');
    const { startSentry, withSentry } = await fresh();
    const use = vi.fn();
    startSentry();
    withSentry(use);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(use).not.toHaveBeenCalled();
    expect(sdk.initSentry).not.toHaveBeenCalled();
  });
});
