/**
 * A LIVE night of the closed-store purge wipes at most 500 stores, also when the follow-up run cannot be queued. A run that threw
 * there would be repeated by the queue from its old start; wiped stores have left the list, so the repeat would wipe 500 more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClosedStore, PurgePorts } from '../../apps/api/src/lib/closed-store-purge';

const h = vi.hoisted(() => ({
  open: [] as Array<{ storeId: string; closedAt: number }>,
  wiped: [] as string[],
  alerts: [] as Array<{ level: string }>,
}));
const NOW = Date.UTC(2034, 5, 1); // past the dry-run period
const DAY = 86_400_000;

vi.mock('@api/lib/closed-store-purge-adapters', () => ({
  closedStorePurgePorts: (): PurgePorts => ({
    listClosed: async (after: ClosedStore | null, limit: number) =>
      h.open.filter(s => !after || s.storeId > after.storeId).slice(0, limit),
    fiscalSummary: async () => ({ count: 0, lastIssuedAt: null }),
    platformRecordsLastAt: async () => null,
    ledger: {
      get: async () => ({ noticeAt: Date.UTC(2034, 0, 1), noticeOutcome: 'sent' }),
      put: async () => undefined,
    },
    notifyOwner: async () => 'sent',
    exportFiscal: async s => ({ key: s.storeId, rows: 0, sha256: 'x' }),
    readBack: async () => ({ rows: 0, sha256: 'x' }),
    wipe: async id => void h.wiped.push(id),
    deleteProofFiles: async () => undefined,
    deleteDirectory: async id => {
      h.open = h.open.filter(s => s.storeId !== id);
    },
    alert: async () => undefined,
    log: () => {},
  }),
}));
vi.mock('@api/services/alerts.service', () => ({
  sendAlert: async (a: never) => void h.alerts.push(a),
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { createFunction: (options: unknown, handler: unknown) => ({ options, handler }) },
}));

import { closedStorePurge } from '@api/lib/inngest/functions/closed-store-purge';

type Ev = { name: string; data?: Record<string, unknown> };
type Out = { done: boolean; held: number };
const job = closedStorePurge as unknown as {
  options: { retries: number };
  handler: (a: unknown) => Promise<Out>;
};

/** One night as the jobs queue runs it: a run that throws is repeated with the SAME event, up to the job's own retries. */
async function night(sendWorks: boolean): Promise<Out[]> {
  const queue: Ev[] = [{ name: 'inngest/scheduled.timer', data: {} }];
  const out: Out[] = [];
  while (queue.length > 0) {
    const event = queue.shift()!;
    for (let attempt = 0; ; attempt++) {
      try {
        out.push(
          await job.handler({
            event,
            step: {
              run: async (_id: string, fn: () => unknown) => fn(),
              sendEvent: async (_id: string, ev: Ev) => {
                if (!sendWorks) throw new Error('queue does not answer');
                queue.push(ev);
              },
            },
          })
        );
        break;
      } catch (err) {
        if (attempt >= job.options.retries) throw err;
      }
    }
  }
  return out;
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.stubEnv('CLOSED_STORE_PURGE_LIVE', 'true');
  h.open = Array.from({ length: 1000 }, (_, i) => ({
    storeId: `s-${String(i).padStart(4, '0')}`,
    closedAt: NOW - 400 * DAY,
  }));
  h.wiped.length = 0;
  h.alerts.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('a live night with 1,000 stores due', () => {
  it('the follow-up cannot be queued: 500 wiped, one P1, not done, and the next night takes the rest', async () => {
    const out = await night(false);
    expect(h.wiped).toHaveLength(500);
    expect(out.map(o => o.done)).toEqual([false]);
    expect(h.alerts.map(a => a.level)).toEqual(['p1']);
    await night(true);
    expect(new Set(h.wiped).size).toBe(1000);
  });

  it('the follow-up is queued: still 500 wiped, and it says 500 were held back', async () => {
    const out = await night(true);
    expect(h.wiped).toHaveLength(500);
    expect(out.reduce((n, o) => n + o.held, 0)).toBe(500);
    expect(out.every(o => !o.done || o.held === 0)).toBe(true);
    expect(h.alerts).toEqual([]);
  });
});
