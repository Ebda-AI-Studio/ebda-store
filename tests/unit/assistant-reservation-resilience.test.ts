/**
 * The reservation of the assistant's daily budget (turn-reservation.ts) when the shared counter misbehaves: a call that never answers must not hold the
 * turn (it falls back to the ledger after a short deadline), a release that came back as an error is seen and logged, and a turn refused only because
 * OTHER running questions fill the cap reads a "busy, try again" sentence, not the daily-limit one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  stuck: false,
  releaseErrors: false,
  counters: new Map<string, number>(),
  ledger: 0,
  warns: [] as string[],
}));

vi.mock('@api/services/redis.service', () => {
  const client = {
    pipeline() {
      const steps: Array<{ cmd: string; key: string }> = [];
      const p = {
        incr(k: string) {
          steps.push({ cmd: 'incr', key: k });
          return p;
        },
        decr(k: string) {
          steps.push({ cmd: 'decr', key: k });
          return p;
        },
        expire(k: string) {
          steps.push({ cmd: 'expire', key: k });
          return p;
        },
        get(k: string) {
          steps.push({ cmd: 'get', key: k });
          return p;
        },
        async exec(): Promise<Array<[Error | null, unknown]>> {
          if (h.stuck) return new Promise(() => undefined);
          const isRelease = steps.some(s => s.cmd === 'decr');
          if (isRelease && h.releaseErrors)
            return steps.map(() => [new Error('shard down'), undefined]);
          return steps.map(s => {
            if (s.cmd === 'incr') h.counters.set(s.key, (h.counters.get(s.key) ?? 0) + 1);
            if (s.cmd === 'decr') h.counters.set(s.key, (h.counters.get(s.key) ?? 0) - 1);
            if (s.cmd === 'expire') return [null, 1];
            return [null, h.counters.has(s.key) ? h.counters.get(s.key)! : null];
          });
        },
      };
      return p;
    },
  };
  return { redis: { getClient: () => client, isAvailable: () => true } };
});
vi.mock('@api/services/ai.service', () => ({
  aiTokensToday: async () => ({ input: 0, output: h.ledger }),
}));
vi.mock('@api/lib/logger', () => ({
  default: {
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    warn: (_o: unknown, msg: string) => {
      h.warns.push(msg);
    },
  },
}));

import {
  CAP_TEXT,
  BUSY_TEXT,
  capSegments,
  dailyOutputCap,
  openTurnMeter,
} from '@api/smart-layer/token-budget';
import { RESERVE_DEADLINE_MS } from '@api/smart-layer/turn-reservation';

const NOW = Date.parse('2026-12-17T10:00:00Z');

beforeEach(() => {
  h.stuck = false;
  h.releaseErrors = false;
  h.counters.clear();
  h.ledger = 0;
  h.warns = [];
});

describe('a counter call that never answers', () => {
  it('the turn falls back to the ledger after the short deadline, it does not hang', async () => {
    h.stuck = true;
    h.ledger = 1_000;
    const started = Date.now();
    const m = await openTurnMeter('s1', NOW);
    expect(Date.now() - started).toBeLessThan(RESERVE_DEADLINE_MS + 1_500);
    expect(m.exhausted).toBe(false);
    expect(h.warns).toContain('assistant_turn_reserve_failed');
    await expect(m.release()).resolves.toBeUndefined(); // nothing was reserved: nothing to give back
  }, 10_000);
});

describe('a release that comes back as an error', () => {
  it('is logged, because the pipeline reports errors in its results instead of throwing', async () => {
    const m = await openTurnMeter('s1', NOW);
    h.releaseErrors = true;
    await m.release();
    expect(h.warns).toContain('assistant_turn_release_failed');
  });
});

describe('only other running questions fill the cap', () => {
  it('reads as "busy, try again in a minute" (Egyptian Arabic and English), not the daily-limit sentence', async () => {
    h.ledger = dailyOutputCap() - 10_000;
    await openTurnMeter('s1', NOW); // another running question holds 12,000
    const m = await openTurnMeter('s1', NOW);
    expect(m.exhausted).toBe(true);
    expect(m.refusalKind).toBe('busy');
    const ar = capSegments('ar', m.refusalKind!);
    const en = capSegments('en', m.refusalKind!);
    expect(JSON.stringify(ar)).toContain(BUSY_TEXT.ar);
    expect(JSON.stringify(en)).toContain(BUSY_TEXT.en);
    expect(BUSY_TEXT.ar).not.toBe(CAP_TEXT.ar);
    expect(BUSY_TEXT.en).toMatch(/busy/i);
    expect(BUSY_TEXT.en).toMatch(/minute/i);
  });

  it('the day really used up still reads as the daily limit', async () => {
    h.ledger = dailyOutputCap();
    const m = await openTurnMeter('s1', NOW);
    expect(m.refusalKind).toBe('tokens');
  });
});
