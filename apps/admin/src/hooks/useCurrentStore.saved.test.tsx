// @vitest-environment jsdom
/**
 * The shop is cached for five minutes. After saving the marketing pixels and coming back, the page was filled from the old
 * copy, and saving again from there would have written the old pixels back.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

const apiGet = vi.fn();
vi.mock('@/lib/api', () => ({ apiGet: (...a: unknown[]) => apiGet(...a) }));

import { useCurrentStore } from './useCurrentStore';
import { ATTENTION_REFRESH_EVENT } from '../lib/store-written';

afterEach(cleanup);

describe('the cached shop after a save', () => {
  it('is read again by the next page', async () => {
    apiGet.mockResolvedValueOnce({ data: { store: { id: 's1', name: 'Old', slug: 'o' } } });
    const first = renderHook(() => useCurrentStore('s1'));
    await waitFor(() => expect(first.result.current.store?.name).toBe('Old'));
    first.unmount();

    // what apiRequest sends after a successful write
    window.dispatchEvent(new Event(ATTENTION_REFRESH_EVENT));

    apiGet.mockResolvedValueOnce({ data: { store: { id: 's1', name: 'New', slug: 'o' } } });
    const next = renderHook(() => useCurrentStore('s1'));
    await waitFor(() => expect(next.result.current.store?.name).toBe('New'));
  });
});
