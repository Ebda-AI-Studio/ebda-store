/** The retry loop behind "No connection, we are trying again": spread, limits, one tab at a time. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSessionWatch,
  SESSION_RENEWAL_LOCK,
  type SessionWatchAnswer,
} from '@ebda/ui/session-watch';

const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  page.visibilityState = 'visible';
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', page);
  vi.stubGlobal('navigator', { onLine: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function watch(answer: () => Promise<SessionWatchAnswer> | SessionWatchAnswer, random = 0.5) {
  const at: number[] = [];
  const started = Date.now();
  const w = createSessionWatch({
    attempt: async () => {
      at.push(Date.now() - started);
      return answer();
    },
    onState: () => {},
    random: () => random,
  });
  w.start();
  return { w, at };
}

describe('session watch', () => {
  it('waits longer each time, up to a minute', async () => {
    const { w, at } = watch(() => 'unknown');
    await pass(300_000);
    w.stop();
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    expect(gaps.slice(0, 7)).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
  });

  it('two pages that fail at the same moment do not ask again at the same moment', async () => {
    const a = watch(() => 'unknown', 0.1);
    const b = watch(() => 'unknown', 0.9);
    await pass(60_000);
    a.w.stop();
    b.w.stop();
    expect(a.at.filter(t => b.at.includes(t))).toEqual([]);
    // Every pause is spread, not only the first: the pages drift apart instead of staying in step.
    const pauses = (at: number[]) => at.slice(1, 5).map((t, i) => t - at[i]!);
    pauses(b.at).forEach((pause, i) => expect(pause).toBeGreaterThan(pauses(a.at)[i]!));
  });

  it('asks a server that said "slow down" no sooner than after 30 seconds', async () => {
    const { w, at } = watch(() => 'throttled', 0);
    await pass(100_000);
    w.stop();
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(30_000);
  });

  it('never has two attempts at once, however often the button is pressed', async () => {
    let running = 0;
    let most = 0;
    const { w, at } = watch(async () => {
      most = Math.max(most, ++running);
      await new Promise(r => setTimeout(r, 500));
      running -= 1;
      return 'unknown';
    });
    for (let i = 0; i < 100; i += 1) {
      w.tryNow();
      await pass(100);
    }
    w.stop();
    expect(most).toBe(1);
    expect(at.length).toBeLessThanOrEqual(6);
  });

  it('a hidden tab waits until somebody looks at it', async () => {
    page.visibilityState = 'hidden';
    const { w, at } = watch(() => 'unknown');
    await pass(600_000);
    expect(at).toEqual([]);
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    await pass(1_000);
    w.stop();
    expect(at).toHaveLength(1);
  });

  it('does not ask while another tab holds the renewal, and asks itself afterwards', async () => {
    let held = true;
    const request = vi.fn((_name: string, _o: unknown, fn: (lock: unknown) => Promise<unknown>) =>
      fn(held ? null : {})
    );
    vi.stubGlobal('navigator', { onLine: true, locks: { request } });
    const { at } = watch(() => 'clear');
    await pass(10_000);
    expect(request.mock.calls[0]![0]).toBe(SESSION_RENEWAL_LOCK);
    expect(at).toEqual([]);
    held = false;
    await pass(5_000);
    expect(at).toHaveLength(1);
  });

  it('a tab that never gives the renewal back does not block this one for ever', async () => {
    const request = (_name: string, _o: unknown, fn: (lock: unknown) => Promise<unknown>) =>
      fn(null);
    vi.stubGlobal('navigator', { onLine: true, locks: { request } });
    const { at } = watch(() => 'clear');
    await pass(30_000);
    expect(at).toEqual([]);
    await pass(30_000);
    expect(at).toHaveLength(1);
  });

  it('a clear answer or stop() ends it for good', async () => {
    const done = watch(() => 'clear');
    const stopped = watch(() => 'unknown');
    stopped.w.stop();
    await pass(600_000);
    window.dispatchEvent(new Event('online'));
    await pass(5_000);
    expect(done.at).toHaveLength(1);
    expect(stopped.at).toEqual([]);
  });
});
