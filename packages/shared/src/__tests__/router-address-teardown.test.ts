/**
 * replaceAddressBar schedules sweeps (0 to 1000 ms) and a retry. A page torn down before they run (a test environment closed,
 * a tab gone) leaves no history or location: they must do nothing, not throw an unhandled error. A newer call replaces them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { replaceAddressBar } from '../utils/router-address';

const g = globalThis as Record<string, unknown>;
const NAMES = ['history', 'location'] as const;
let saved: Record<string, unknown>;

function install(path: string, state: unknown = { __NA: true, tree: '?token=abc' }) {
  const loc = {
    pathname: path.split('?')[0],
    search: path.includes('?') ? `?${path.split('?')[1]}` : '',
  };
  const hist = {
    state,
    replaceState: vi.fn((s: unknown, _t: string, url?: string | null) => {
      hist.state = s;
      if (url) {
        loc.pathname = url.split('?')[0];
        loc.search = url.includes('?') ? `?${url.split('?')[1]}` : '';
      }
    }),
  };
  g.history = hist;
  g.location = loc;
  return { hist, loc };
}

describe('replaceAddressBar after the page is gone', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    saved = Object.fromEntries(NAMES.map(n => [n, g[n]]));
  });
  afterEach(() => {
    vi.useRealTimers();
    for (const n of NAMES) {
      if (saved[n] === undefined) delete g[n];
      else g[n] = saved[n];
    }
  });

  it('the delayed sweeps do nothing and do not throw once history and location are gone', () => {
    install('/verify-email?token=abc');
    replaceAddressBar('/verify-email', '?token=abc');
    delete g.history;
    delete g.location;
    expect(() => vi.runAllTimers()).not.toThrow();
  });

  it('the retry (router patch not installed yet) does nothing and does not throw once the page is gone', () => {
    // a router entry the replace cannot adopt: the state keeps __NA only if given back, so the first adopt fails
    const { hist } = install('/verify-email?token=abc');
    hist.replaceState.mockImplementation((s: unknown) => {
      hist.state = s;
    });
    replaceAddressBar('/verify-email', '?token=abc');
    delete g.history;
    delete g.location;
    expect(() => vi.runAllTimers()).not.toThrow();
  });

  it('a newer call clears the timers of the earlier one', () => {
    install('/verify-email?token=abc');
    replaceAddressBar('/verify-email', '?token=abc');
    const one = vi.getTimerCount();
    expect(one).toBeGreaterThan(0);
    replaceAddressBar('/verify-email', '?token=abc');
    expect(vi.getTimerCount()).toBe(one);
  });

  it('the sweeps stop when the visit moved on to another path', () => {
    const { hist, loc } = install('/verify-email?token=abc', { __NA: true, tree: '?token=abc' });
    replaceAddressBar('/verify-email', '?token=abc');
    const before = hist.replaceState.mock.calls.length;
    loc.pathname = '/elsewhere';
    hist.state = { __NA: true, tree: '?token=abc' };
    vi.runAllTimers();
    expect(hist.replaceState.mock.calls.length).toBe(before);
  });
});

describe('a second call (the language switch) carries the old query of the first call forward', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    saved = Object.fromEntries(NAMES.map(n => [n, g[n]]));
  });
  afterEach(() => {
    vi.useRealTimers();
    for (const n of NAMES) {
      if (saved[n] === undefined) delete g[n];
      else g[n] = saved[n];
    }
  });

  for (const [first, second] of [
    ['/en/auth/verify-email', '/ar/auth/verify-email'],
    ['/ar/auth/reset-password', '/en/auth/reset-password'],
    ['/verify-email', '/verify-email'],
  ]) {
    it(`the router writing its old entry after the second call is still cleaned (${first} then ${second})`, () => {
      const { hist } = install(`${first}?token=abc`);
      // Next's patch: a state that is not its own gets the router's keys copied in
      const plain = hist.replaceState.getMockImplementation()!;
      hist.replaceState.mockImplementation((s: any, t: string, url?: string | null) => {
        const cur = hist.state as any;
        plain(s?.__NA ? s : { ...s, __NA: true, tree: cur?.tree }, t, url);
      });
      replaceAddressBar(first, '?token=abc'); // the page cleans the bar
      replaceAddressBar(second); // the language switch, a moment later, with no old query
      hist.state = { __NA: true, tree: '?token=abc' }; // the router writes its entry once more from the tree it held
      vi.runAllTimers();
      expect(JSON.stringify(hist.state)).not.toContain('token=abc');
    });
  }
});
