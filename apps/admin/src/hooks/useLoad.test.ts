// @vitest-environment jsdom
/** A read that fails is said, not drawn as empty, and retry asks again. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup, act } from '@testing-library/react';

const apiGet = vi.fn();
vi.mock('@/lib/api', () => ({ apiGet: (...a: unknown[]) => apiGet(...a) }));

import { useLoad } from './useLoad';

afterEach(() => {
  cleanup();
  apiGet.mockReset();
});

describe('useLoad', () => {
  it('reports a failure without handing over data, and a retry that works clears it', async () => {
    apiGet.mockResolvedValue({ data: null, error: { message: 'could not load' } });
    const onData = vi.fn();
    const { result } = renderHook(() => useLoad('/things', onData));
    await waitFor(() => expect(result.current.loadError).toBe('could not load'));
    expect(onData).not.toHaveBeenCalled();

    apiGet.mockResolvedValue({ data: [1], error: null });
    await act(async () => result.current.retry());
    await waitFor(() => expect(onData).toHaveBeenCalledWith([1]));
    expect(result.current.loadError).toBeNull();
  });

  it('loads nothing without an address', () => {
    renderHook(() => useLoad(null, vi.fn()));
    expect(apiGet).not.toHaveBeenCalled();
  });
});
