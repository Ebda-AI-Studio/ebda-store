// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  catalogueFor,
  ensureNamespaces,
  missingNamespaces,
  prefetchNamespaces,
  resetMessageStore,
  takeFailure,
  TEXTS_TIMEOUT_MS,
} from '../message-store';

const answer = (version: string | null, body: unknown) => async () =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: version ? { 'x-i18n-version': version } : {},
  });

beforeEach(() => resetMessageStore());
afterEach(() => vi.useRealTimers());

describe('a failure belongs to the request that made it', () => {
  it('a failure recorded by an earlier request is not handed to a later one that succeeded', async () => {
    catalogueFor('ar', { common: { a: 'x' } });
    await ensureNamespaces('ar', ['orders'], 'v1', async () => {
      throw new Error('offline');
    });
    // the same namespaces again, this time answered: the old failure must not survive it
    await ensureNamespaces('ar', ['orders'], 'v1', answer('v1', { orders: { title: 'ok' } }));
    expect(takeFailure('ar', ['orders'])).toBeNull();
  });
});

describe('a stalled texts request has a time limit', () => {
  /** A request that never answers, and gives up only when it is told to. */
  const stalled = (calls: string[]): typeof fetch =>
    ((url: string, init?: RequestInit) => {
      calls.push(url);
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }) as unknown as typeof fetch;

  it('it fails after the limit, so the one-at-a-time slot of the intent prefetch is free again', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    catalogueFor('ar', { common: { a: 'x' } });
    prefetchNamespaces('orders', 'ar', ['orders'], 'v1', stalled(calls));
    prefetchNamespaces('products', 'ar', ['products'], 'v1', stalled(calls));
    expect(calls).toHaveLength(1); // one at a time while the first is open
    await vi.advanceTimersByTimeAsync(TEXTS_TIMEOUT_MS + 10);
    prefetchNamespaces('products', 'ar', ['products'], 'v1', stalled(calls));
    expect(calls).toHaveLength(2); // the stalled one did not turn prefetching off for the tab
    expect(takeFailure('ar', ['orders'])).not.toBeNull();
  });
});

describe('ensureNamespaces and the build version', () => {
  it('keeps the texts when the server answers for the version the page asked for', async () => {
    catalogueFor('ar', { common: { a: 'x' } });
    await ensureNamespaces('ar', ['orders'], 'v1', answer('v1', { orders: { title: 'الطلبات' } }));
    expect(missingNamespaces('ar', ['orders'])).toEqual([]);
  });

  it('keeps NOTHING from a server of another build: the texts could be older or newer than the page', async () => {
    catalogueFor('ar', { common: { a: 'x' } });
    await ensureNamespaces('ar', ['orders'], 'v1', answer('v2', { orders: { title: 'old' } }));
    expect(missingNamespaces('ar', ['orders'])).toEqual(['orders']);
    // recorded as a failure, so the provider does a full page load (the server seeds the right texts)
    expect(takeFailure('ar', ['orders'])).toBeInstanceOf(Error);
  });

  it('a reply with no version header is not trusted either', async () => {
    catalogueFor('ar', { common: { a: 'x' } });
    await ensureNamespaces('ar', ['orders'], 'v1', answer(null, { orders: { title: 'x' } }));
    expect(missingNamespaces('ar', ['orders'])).toEqual(['orders']);
  });
});
