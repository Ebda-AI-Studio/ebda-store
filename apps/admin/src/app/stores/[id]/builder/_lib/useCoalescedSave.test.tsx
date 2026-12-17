// @vitest-environment jsdom
/**
 * #1524 review (finding 6): quick one-click theme choices each put their edit in the document at once (one Undo step each),
 * but their draft save is ONE write after the last click: the last choice wins, and the 30-a-minute write limit is not spent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useCoalescedSave } from './useCoalescedSave';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useCoalescedSave', () => {
  it('three quick calls make one write, and every caller gets its answer', async () => {
    const save = vi.fn(async () => true);
    const { result } = renderHook(() => useCoalescedSave(save, 400));
    const answers: Promise<boolean>[] = [];
    await act(async () => {
      answers.push(result.current());
      await vi.advanceTimersByTimeAsync(100);
      answers.push(result.current());
      await vi.advanceTimersByTimeAsync(100);
      answers.push(result.current());
      expect(save).not.toHaveBeenCalled(); // still waiting for a quiet moment
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(await Promise.all(answers)).toEqual([true, true, true]);
  });

  it('a call after the quiet moment is a second write, and a failure reaches every waiting caller', async () => {
    const save = vi.fn(async () => false);
    const { result } = renderHook(() => useCoalescedSave(save, 400));
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    await act(async () => {
      first = result.current();
      await vi.advanceTimersByTimeAsync(500);
      second = result.current();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(await first).toBe(false);
    expect(await second).toBe(false);
  });

  it('asks the latest save function, not the one from the first call', async () => {
    const a = vi.fn(async () => true);
    const b = vi.fn(async () => true);
    const { result, rerender } = renderHook(({ fn }) => useCoalescedSave(fn, 400), {
      initialProps: { fn: a },
    });
    act(() => void result.current());
    rerender({ fn: b }); // the save function changed before the quiet moment
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });
});
