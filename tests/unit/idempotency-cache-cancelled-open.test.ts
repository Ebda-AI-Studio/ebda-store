import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import logger from '@api/lib/logger';
import { runWithWaitUntil } from '@api/cf/bindings';
import { IdempotencyCache } from '@api/services/payment-providers/gateway-http';
import { PaymentProviderError } from '@api/services/payment-providers/types';

// FOUND-MONEY (third money group): a shopper disconnects while a card payment is being opened at the gateway. The call must
// survive the disconnect (waitUntil), the retry must get the SAME answer (same payment page, one gateway call), a failed call
// must not be remembered, and a call that may still be running must never be started a second time.

type Opened = { providerRef: string };
const open = (ref = 'P1'): Opened => ({ providerRef: ref });

describe('IdempotencyCache: a cancelled first request does not strand the retry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(logger.error).mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('hands the gateway call to waitUntil so the disconnect does not cancel it', async () => {
    const kept: Array<Promise<unknown>> = [];
    const cache = new IdempotencyCache<Opened>();
    const run = vi.fn(async () => open());
    await runWithWaitUntil(
      p => kept.push(p),
      () => cache.once('s', 'k1', run)
    );
    expect(kept).toHaveLength(1);
  });

  it('the retry after the first caller left gets the same page: one gateway call', async () => {
    const cache = new IdempotencyCache<Opened>();
    let finish!: (v: Opened) => void;
    const run = vi.fn(() => new Promise<Opened>(r => (finish = r)));
    void cache.once('s', 'k2', run).catch(() => undefined); // the first request: nobody waits for it any more
    const retry = cache.once(
      's',
      'k2',
      vi.fn(async () => open('SECOND'))
    );
    finish(open('FIRST'));
    expect(await retry).toEqual({ providerRef: 'FIRST' });
    expect(run).toHaveBeenCalledTimes(1);
    // and later too (the answer is kept for the retry that comes after the page was opened)
    expect(
      await cache.once(
        's',
        'k2',
        vi.fn(async () => open('THIRD'))
      )
    ).toEqual({
      providerRef: 'FIRST',
    });
  });

  it('a failed call is cleared by its own settle handler, even when no caller is left, so the retry can call again', async () => {
    const cache = new IdempotencyCache<Opened>();
    let fail!: (e: Error) => void;
    const first = vi.fn(() => new Promise<Opened>((_, rej) => (fail = rej)));
    const gone = cache.once('s', 'k3', first);
    gone.catch(() => undefined);
    fail(new Error('gateway down'));
    await vi.advanceTimersByTimeAsync(0);
    const second = vi.fn(async () => open('OK'));
    expect(await cache.once('s', 'k3', second)).toEqual({ providerRef: 'OK' });
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('a retry that finds the call still open fails retryably at the limit and does NOT call the gateway again', async () => {
    const cache = new IdempotencyCache<Opened>(5_000, 3_600_000, 45_000);
    const run = vi.fn(() => new Promise<Opened>(() => undefined)); // never settles
    void cache.once('s', 'k4', run);
    const again = vi.fn(async () => open('DUP'));
    const retry = cache.once('s', 'k4', again);
    const seen = retry.catch(e => e);
    await vi.advanceTimersByTimeAsync(45_001);
    const err = await seen;
    expect(err).toBeInstanceOf(PaymentProviderError);
    expect((err as PaymentProviderError).code).toBe('PROVIDER_UNAVAILABLE');
    expect(again).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a call lost past the limit is replaced by the next retry, and that is logged as an error', async () => {
    const cache = new IdempotencyCache<Opened>(5_000, 3_600_000, 45_000);
    void cache.once('s', 'k5', () => new Promise<Opened>(() => undefined));
    await vi.advanceTimersByTimeAsync(45_001);
    const next = vi.fn(async () => open('NEW'));
    expect(await cache.once('s', 'k5', next)).toEqual({ providerRef: 'NEW' });
    expect(next).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalled();
  });

  it('a first call that ended with the runtime "request has since ended" error is never re-run by the retry', async () => {
    const cache = new IdempotencyCache<Opened>();
    let fail!: (e: Error) => void;
    void cache
      .once('s', 'k6', () => new Promise<Opened>((_, rej) => (fail = rej)))
      .catch(() => undefined);
    const again = vi.fn(async () => open('DUP'));
    const retry = cache.once('s', 'k6', again).catch(e => e);
    fail(new Error('This promise was created by a request that has since ended'));
    const err = await retry;
    expect((err as PaymentProviderError).code).toBe('PROVIDER_UNAVAILABLE');
    expect(again).not.toHaveBeenCalled();
  });
});
