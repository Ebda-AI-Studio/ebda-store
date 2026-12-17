// @vitest-environment jsdom
/**
 * #1524 review (finding 6): quick one-click theme choices each put their edit in the document at once (one Undo step each),
 * but their draft save is ONE write after the last click: the last choice wins, and the 30-a-minute write limit is not spent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { flushThenPublish, useCoalescedSave } from './useCoalescedSave';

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
      answers.push(result.current.save());
      await vi.advanceTimersByTimeAsync(100);
      answers.push(result.current.save());
      await vi.advanceTimersByTimeAsync(100);
      answers.push(result.current.save());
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
      first = result.current.save();
      await vi.advanceTimersByTimeAsync(500);
      second = result.current.save();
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
    act(() => void result.current.save());
    rerender({ fn: b }); // the save function changed before the quiet moment
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });
});

describe('a waiting write is never lost', () => {
  it('flush() runs it now, once, and answers the callers', async () => {
    const save = vi.fn(async () => true);
    const { result } = renderHook(() => useCoalescedSave(save, 400));
    let answer!: Promise<boolean>;
    await act(async () => {
      answer = result.current.save();
      expect(save).not.toHaveBeenCalled();
      await result.current.flush();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(await answer).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(save).toHaveBeenCalledTimes(1); // the timer was cancelled, no second write
  });

  it('flush() with nothing waiting writes nothing', async () => {
    const save = vi.fn(async () => true);
    const { result } = renderHook(() => useCoalescedSave(save, 400));
    await act(async () => {
      await result.current.flush();
    });
    expect(save).not.toHaveBeenCalled();
  });

  it('leaving the panel (unmount) sends the waiting write instead of dropping it', async () => {
    const save = vi.fn(async () => true);
    const { result, unmount } = renderHook(() => useCoalescedSave(save, 400));
    act(() => void result.current.save());
    unmount();
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe('flushThenPublish', () => {
  it('the waiting write finishes BEFORE the publish starts, and the publish answer is returned', async () => {
    const order: string[] = [];
    let finish!: (ok: boolean) => void;
    const run = vi.fn(
      () =>
        new Promise<boolean>(r => {
          order.push('write:start');
          finish = r;
        })
    );
    const publish = vi.fn(async () => {
      order.push('publish');
      return 'ok' as const;
    });
    const { result } = renderHook(() => useCoalescedSave(run, 400));
    let answer!: Promise<'ok'>;
    await act(async () => {
      void result.current.save(); // a choice waiting for its quiet moment
      answer = flushThenPublish(result.current, publish);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(order).toEqual(['write:start']); // the write went out now, the publish waits for it
    expect(publish).not.toHaveBeenCalled();
    await act(async () => {
      finish(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(await answer).toBe('ok');
    expect(order).toEqual(['write:start', 'publish']);
    expect(run).toHaveBeenCalledTimes(1); // and it is not written a second time when the quiet moment ends
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(run).toHaveBeenCalledTimes(1);
  });
});
