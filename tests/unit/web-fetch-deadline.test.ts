import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchWithDeadline,
  FetchDeadlineError,
  isDeadlineError,
  nullUnlessDeadline,
  OPTIONAL_READ_DEADLINE_MS,
  READ_DEADLINE_MS,
} from '../../apps/web/src/lib/fetch-deadline';
import { fetchCustomPage } from '../../apps/web/src/lib/custom-page';
import { fetchSlugRedirect } from '../../apps/web/src/lib/slug-redirect';
import { fetchStoreBySlug } from '../../apps/web/src/lib/agent-store-resolver';
import { fetchPublicShippingZones } from '../../apps/web/src/lib/shipping-public';
import { fetchCodOffer } from '../../apps/web/src/lib/cod-offer';

/**
 * SERVER FETCH DEADLINE (audit 2026-12-17 item 12). What a read that never answers turns into:
 *  - the helper ends it after the deadline with a FetchDeadlineError, with no AbortSignal (so Next's per-render
 *    request dedupe still applies) and without leaking the URL (it can carry a token);
 *  - primary reads surface the error (an error page / "try again"), they are NOT turned into null, [] or a 404;
 *  - optional extras keep their existing fallback (the section is hidden).
 */
const hang = () => new Promise<Response>(() => {});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('fetchWithDeadline', () => {
  it('returns the response when it arrives in time and clears its timer', async () => {
    const res = new Response('ok');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res));
    await expect(fetchWithDeadline('https://api.test/x')).resolves.toBe(res);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects with FetchDeadlineError after the default deadline, without the URL in the message', async () => {
    vi.stubGlobal('fetch', vi.fn(hang));
    const p = fetchWithDeadline('https://api.test/public/order-status/SECRET-TOKEN');
    const settled = p.then(
      () => null,
      e => e
    );
    await vi.advanceTimersByTimeAsync(READ_DEADLINE_MS - 1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    const error = await settled;
    expect(error).toBeInstanceOf(FetchDeadlineError);
    expect(isDeadlineError(error)).toBe(true);
    expect(String((error as Error).message)).not.toContain('SECRET-TOKEN');
    expect((error as FetchDeadlineError).deadlineMs).toBe(READ_DEADLINE_MS);
  });

  it('honours a per-call deadline and strips the option before calling fetch', async () => {
    const f = vi.fn(hang);
    vi.stubGlobal('fetch', f);
    const settled = fetchWithDeadline('https://api.test/x', {
      deadlineMs: OPTIONAL_READ_DEADLINE_MS,
      headers: { a: 'b' },
    }).then(
      () => null,
      e => e
    );
    await vi.advanceTimersByTimeAsync(OPTIONAL_READ_DEADLINE_MS);
    expect(await settled).toBeInstanceOf(FetchDeadlineError);
    const init = f.mock.calls[0]![1] as Record<string, unknown>;
    expect(init.deadlineMs).toBeUndefined();
    // No signal of ours: Next skips request memoisation for a fetch that carries one.
    expect(init.signal).toBeUndefined();
    expect(init.headers).toEqual({ a: 'b' });
  });

  it('passes a fetch error through unchanged (a dropped connection is not a deadline)', async () => {
    const boom = new TypeError('fetch failed');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(boom));
    await expect(fetchWithDeadline('https://api.test/x')).rejects.toBe(boom);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels the body of an answer that arrives after the deadline', async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(r => (answer = r)))
    );
    const settled = fetchWithDeadline('https://api.test/x').then(
      () => null,
      e => e
    );
    await vi.advanceTimersByTimeAsync(READ_DEADLINE_MS);
    expect(await settled).toBeInstanceOf(FetchDeadlineError);
    const cancel = vi.fn().mockResolvedValue(undefined);
    answer({ body: { cancel } } as unknown as Response);
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('nullUnlessDeadline keeps the old null-on-failure read but never hides a deadline', () => {
    expect(nullUnlessDeadline(new TypeError('fetch failed'))).toBeNull();
    expect(() => nullUnlessDeadline(new FetchDeadlineError(8000))).toThrow(FetchDeadlineError);
  });
});

describe('what a missed deadline means at each kind of call site', () => {
  it('a custom page that never answers is an error, not "no such page"', async () => {
    vi.stubGlobal('fetch', vi.fn(hang));
    const settled = fetchCustomPage('store-1', 'about-us').then(
      v => ({ v }),
      e => ({ e })
    );
    await vi.advanceTimersByTimeAsync(READ_DEADLINE_MS);
    const out = (await settled) as { v?: unknown; e?: unknown };
    expect(out.e).toBeInstanceOf(FetchDeadlineError);
    expect(out.v).toBeUndefined(); // not null
  });

  it('a slug-redirect read that never answers is an error, not "no redirect" (which ends in a 404)', async () => {
    vi.stubGlobal('fetch', vi.fn(hang));
    const settled = fetchSlugRedirect(
      { id: 's1', domain: 'x.test' } as never,
      'product',
      'old'
    ).then(
      v => ({ v }),
      e => ({ e })
    );
    await vi.advanceTimersByTimeAsync(READ_DEADLINE_MS);
    expect(((await settled) as { e?: unknown }).e).toBeInstanceOf(FetchDeadlineError);
  });

  it('the agent store resolver does not turn a hang into "no such store"', async () => {
    vi.stubGlobal('fetch', vi.fn(hang));
    const settled = fetchStoreBySlug('some-shop').then(
      v => ({ v }),
      e => ({ e })
    );
    await vi.advanceTimersByTimeAsync(READ_DEADLINE_MS);
    expect(((await settled) as { e?: unknown }).e).toBeInstanceOf(FetchDeadlineError);
  });

  it('optional extras keep their fallback, after the SHORT deadline: shipping detail [] and COD badge null', async () => {
    vi.stubGlobal('fetch', vi.fn(hang));
    const zones = fetchPublicShippingZones('store-1');
    const cod = fetchCodOffer({ id: 'store-1', domain: null });
    await vi.advanceTimersByTimeAsync(OPTIONAL_READ_DEADLINE_MS);
    await expect(zones).resolves.toEqual([]);
    await expect(cod).resolves.toBeNull();
  });
});
