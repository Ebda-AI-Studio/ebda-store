import { describe, expect, it } from 'vitest';
import {
  apiPhaseOf,
  parseApiServerTiming,
  runTimed,
  serverTimingValue,
  timeApiFetch,
  timePhase,
  timedR2,
  withServerTiming,
} from './request-timing';

describe('request timing (Ruling WEB-TTFB-TIMING-1)', () => {
  it('files an API path under a fixed word, never the path', () => {
    expect(apiPhaseOf('/api/v1/public/store/resolve')).toBe('resolve');
    expect(apiPhaseOf('/api/v1/auth/me')).toBe('auth');
    expect(apiPhaseOf('/api/v1/public/products')).toBe('data');
    expect(apiPhaseOf('/api/v1/public/store/resolve-secret-thing')).toBe('data');
  });

  it('reads only the API storage kinds it knows, and only numbers', () => {
    expect(
      parseApiServerTiming(
        'handler;dur=20.5, d1;desc="2";dur=11, evil-name;dur=9, kv;dur=abc, auth-state;desc="1";dur=7, earlyhints'
      )
    ).toEqual([
      { kind: 'handler', ms: 20.5 },
      { kind: 'd1', ms: 11 },
      { kind: 'auth-state', ms: 7 },
    ]);
    expect(parseApiServerTiming(null)).toEqual([]);
  });

  it('is a no-op outside a timing context', async () => {
    expect(serverTimingValue()).toBeNull();
    expect(await timePhase('origin', async () => 5)).toBe(5);
    const html = new Response('x', { headers: { 'content-type': 'text/html' } });
    expect(withServerTiming(html).headers.get('server-timing')).toBeNull();
  });

  it('sums repeated phases and times R2 operations through the proxy, bound to the real bucket', async () => {
    const bucket = {
      marker: 'kept',
      async get(key: string) {
        return this === bucket ? `got:${key}` : 'wrong this';
      },
    };
    const value = await runTimed(async () => {
      const r2 = timedR2(bucket)!;
      expect(r2.marker).toBe('kept');
      expect(await r2.get('a')).toBe('got:a');
      await r2.get('b');
      await timePhase('origin', async () => undefined);
      return serverTimingValue('HIT');
    });
    expect(value).toMatch(
      /^r2;desc="2";dur=\d+\.\d, origin;dur=\d+\.\d, edge;desc="HIT", total;dur=\d+\.\d$/
    );
  });

  it('keeps the edge state to letters and dashes', async () => {
    const value = await runTimed(async () => serverTimingValue('HIT"; evil=1'));
    expect(value).toContain('edge;desc="HITevil"');
    expect(value).not.toMatch(/[=;]\s*1/);
  });

  it('a fetch to another origin is passed through untimed', async () => {
    const value = await runTimed(async () => {
      await timeApiFetch(
        'https://elsewhere.example/x',
        'https://api.ebda.app',
        async () => new Response('ok')
      );
      return serverTimingValue();
    });
    expect(value).toMatch(/^total;dur=/);
  });
});
