/**
 * COST-LIMITS-1216: the assistant's daily output-token budget is reserved ACROSS parallel turns of one store. Each turn reserves a worst-case slice in a
 * shared counter before it runs and gives it back when it ends; a turn that starts while others are in flight counts their reservations as spent. The
 * reservation expires on its own (time buckets), so a Worker that dies mid-turn never holds budget for long. No storage call happens per model call.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  counters: new Map<string, number>(),
  available: true,
  fail: false,
  calls: 0,
  ledger: 0,
  ledgerThrows: false,
  events: [] as string[],
}));

vi.mock('@api/services/redis.service', () => {
  const client = {
    pipeline() {
      const steps: Array<() => number | null> = [];
      const p = {
        incr(k: string) {
          steps.push(() => {
            h.counters.set(k, (h.counters.get(k) ?? 0) + 1);
            return h.counters.get(k)!;
          });
          return p;
        },
        decr(k: string) {
          steps.push(() => {
            h.counters.set(k, (h.counters.get(k) ?? 0) - 1);
            return h.counters.get(k)!;
          });
          return p;
        },
        expire() {
          steps.push(() => 1);
          return p;
        },
        get(k: string) {
          steps.push(() => (h.counters.has(k) ? h.counters.get(k)! : null));
          return p;
        },
        async exec() {
          h.calls++;
          await Promise.resolve();
          if (h.fail) throw new Error('DO down');
          h.events.push('reserve');
          return steps.map(s => [null, s()] as [null, number | null]);
        },
      };
      return p;
    },
  };
  return { redis: { getClient: () => client, isAvailable: () => h.available } };
});
vi.mock('@api/services/ai.service', () => ({
  aiTokensToday: async () => {
    h.events.push('read');
    if (h.ledgerThrows) throw new Error('db down');
    return { input: 0, output: h.ledger };
  },
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  LEDGER_READ_FAILED_ALLOWANCE_TOKENS,
  dailyOutputCap,
  openTurnMeter,
} from '@api/smart-layer/token-budget';
import {
  RESERVE_BUCKET_MS,
  RESERVE_UNIT_TOKENS,
  RESERVE_UNITS_PER_TURN,
} from '@api/smart-layer/turn-reservation';

const RESERVED = RESERVE_UNIT_TOKENS * RESERVE_UNITS_PER_TURN;
const NOW = Date.parse('2026-12-17T10:00:00Z');

/** One turn: spend `step` output tokens per call until the meter refuses; returns what it actually spent. */
function spendUntilRefused(meter: Awaited<ReturnType<typeof openTurnMeter>>, step: number) {
  let spent = 0;
  for (let i = 0; i < 100; i++) {
    try {
      meter.before();
    } catch {
      break;
    }
    meter.add(step);
    spent += step;
  }
  return spent;
}

beforeEach(() => {
  h.counters.clear();
  h.available = true;
  h.fail = false;
  h.calls = 0;
  h.ledger = 0;
  h.ledgerThrows = false;
  h.events = [];
});

describe('parallel turns at the edge of the daily cap', () => {
  it('N turns started together never exceed the cap by more than one turn`s reservation', async () => {
    const room = 20_000;
    h.ledger = dailyOutputCap() - room;
    const meters = await Promise.all(Array.from({ length: 10 }, () => openTurnMeter('s1', NOW)));
    const total = meters.reduce((n, m) => n + spendUntilRefused(m, 1_000), 0);
    expect(total).toBeLessThanOrEqual(room + RESERVED);
    // and without the reservation every one of them would have been given the whole room: the old behaviour spent about N x room
    expect(total).toBeLessThan(room * 3);
  });

  it('a turn that ends gives its reservation back, so the next turn is not held by it', async () => {
    h.ledger = dailyOutputCap() - 10_000;
    const first = await openTurnMeter('s1', NOW);
    const second = await openTurnMeter('s1', NOW); // sees the first's reservation: no room left
    expect(second.exhausted).toBe(true);
    await first.release();
    await second.release();
    const third = await openTurnMeter('s1', NOW);
    expect(third.exhausted).toBe(false);
  });

  it('a reservation nobody released (the Worker died) expires with its time bucket', async () => {
    h.ledger = dailyOutputCap() - 10_000;
    await openTurnMeter('s1', NOW); // never released
    const soon = await openTurnMeter('s1', NOW + 1000);
    expect(soon.exhausted).toBe(true);
    const later = await openTurnMeter('s1', NOW + 3 * RESERVE_BUCKET_MS);
    expect(later.exhausted).toBe(false);
  });

  it('another store is not affected by the reservation', async () => {
    h.ledger = dailyOutputCap() - 10_000;
    await openTurnMeter('s1', NOW);
    expect((await openTurnMeter('s2', NOW)).exhausted).toBe(false);
  });
});

describe('order of the reservation and the ledger read', () => {
  it('the slice is reserved first and the ledger read after, so a turn that finishes in between is counted twice at worst, never missed', async () => {
    await openTurnMeter('s1', NOW);
    expect(h.events).toEqual(['reserve', 'read']);
  });
});

describe('a closed connection', () => {
  it('stops further model calls without being a cap refusal, and keeps the reservation until release', async () => {
    h.ledger = dailyOutputCap() - 10_000;
    const m = await openTurnMeter('s1', NOW);
    m.before();
    m.abort();
    expect(() => m.before()).toThrow();
    expect(m.capHit).toBe(false); // not shown as a cap sentence
    // the slice is still held: another turn sees it until this one releases
    const other = await openTurnMeter('s1', NOW);
    expect(other.exhausted).toBe(true);
    await other.release();
    await m.release();
    expect((await openTurnMeter('s1', NOW)).exhausted).toBe(false);
  });
});

describe('cost of the reservation', () => {
  it('no storage call per model call: one round trip to reserve, one to release', async () => {
    const m = await openTurnMeter('s1', NOW);
    const afterOpen = h.calls;
    expect(afterOpen).toBe(1);
    for (let i = 0; i < 5; i++) {
      m.before();
      m.add(100);
    }
    expect(h.calls).toBe(afterOpen);
    await m.release();
    expect(h.calls).toBe(afterOpen + 1);
    await m.release(); // idempotent
    expect(h.calls).toBe(afterOpen + 1);
  });

  it('the counter unreachable: the turn runs on the ledger alone (no refusal because of the counter)', async () => {
    h.available = false;
    h.ledger = 0;
    expect((await openTurnMeter('s1', NOW)).exhausted).toBe(false);
    h.available = true;
    h.fail = true;
    const m = await openTurnMeter('s1', NOW);
    expect(m.exhausted).toBe(false);
    await expect(m.release()).resolves.toBeUndefined();
  });
});

describe('a failed usage read', () => {
  it('gives a small fixed allowance, not zero usage', async () => {
    h.ledgerThrows = true;
    const m = await openTurnMeter('s1', NOW);
    expect(m.exhausted).toBe(false);
    const spent = spendUntilRefused(m, 500);
    expect(spent).toBeGreaterThan(0);
    expect(spent).toBeLessThanOrEqual(LEDGER_READ_FAILED_ALLOWANCE_TOKENS + 500);
  });
});
