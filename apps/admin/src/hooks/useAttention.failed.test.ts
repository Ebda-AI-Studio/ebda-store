// @vitest-environment jsdom
/** A feed that never arrived is "unknown", and the hook says which: still loading, or could not be read. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup, act } from '@testing-library/react';

const apiGetQuiet = vi.fn();
vi.mock('../lib/api', () => ({
  ATTENTION_REFRESH_EVENT: 'attention:refresh',
  apiGetQuiet: (...a: unknown[]) => apiGetQuiet(...a),
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/stores/x' }));

import { useAttention } from './useAttention';

const fail = (status: number) => ({ data: null, error: { message: 'x', status, code: 'X' } });

afterEach(() => {
  cleanup();
  apiGetQuiet.mockReset();
});

describe('useAttention when the read fails', () => {
  it('a first read that fails is reported as failed, and a retry that works clears it', async () => {
    apiGetQuiet.mockResolvedValue(fail(500));
    const { result } = renderHook(() => useAttention('s-failed'));
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.loaded).toBe(false);

    apiGetQuiet.mockResolvedValue({ data: { items: [] }, error: null });
    await act(async () => result.current.refresh());
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.failed).toBe(false);
  });

  it('a later failure keeps the last good feed', async () => {
    apiGetQuiet.mockResolvedValue({ data: { items: [] }, error: null });
    const { result } = renderHook(() => useAttention('s-later'));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    apiGetQuiet.mockResolvedValue(fail(500));
    await act(async () => result.current.refresh());
    expect(result.current.loaded).toBe(true);
    expect(result.current.failed).toBe(false);
  });

  it.each([402, 403])('a refusal (%i) is nothing to show, not a failure', async status => {
    apiGetQuiet.mockResolvedValue(fail(status));
    const { result } = renderHook(() => useAttention(`s-${status}`));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.failed).toBe(false);
    expect(result.current.items).toEqual([]);
  });
});
