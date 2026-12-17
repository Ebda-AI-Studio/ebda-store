// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  catalogueFor,
  ensureNamespaces,
  FULL_LOAD_RESET_MS,
  fullLoadStarted,
  markFullLoad,
  missingNamespaces,
  resetMessageStore,
  takeFailure,
} from '../message-store';

const answer = (version: string | null, body: unknown) => async () =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: version ? { 'x-i18n-version': version } : {},
  });

beforeEach(() => resetMessageStore());
afterEach(() => vi.useRealTimers());

describe('the "full page load started" flag', () => {
  it('clears itself after a short delay, so links never stay dead when the merchant chose Stay', () => {
    vi.useFakeTimers();
    markFullLoad();
    expect(fullLoadStarted()).toBe(true);
    vi.advanceTimersByTime(FULL_LOAD_RESET_MS - 1);
    expect(fullLoadStarted()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(fullLoadStarted()).toBe(false);
  });

  it('clears when the page is shown again from the back/forward cache (pageshow)', () => {
    markFullLoad();
    expect(fullLoadStarted()).toBe(true);
    window.dispatchEvent(new Event('pageshow'));
    expect(fullLoadStarted()).toBe(false);
  });
});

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
