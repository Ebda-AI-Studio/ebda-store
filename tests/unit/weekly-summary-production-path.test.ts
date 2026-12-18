/**
 * The weekly summary cron on the PRODUCTION path (review of #1475): every production store lives on its Durable Object, and a job
 * run hides the DO stores from `storeDirectory` (lib/jobs/do-guard.ts guardedRun), so a cron that lists with the plain directory
 * visits ZERO stores and no mail is ever sent. The job lists every store with `allStoresDirectory` and is in ALL_STORES_JOBS.
 * This runs the real guard (JOBS_ON_DO=1, the store flagged) around the real cron handler, with a directory that honours the hidden
 * stores the way the real one does: an eligible active DO store is visited, a suspended or closed one is not, and the plain directory
 * (the old code) would have seen nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const DO_ACTIVE = '5c000000-0000-4000-8000-000000000001';
const DO_SUSPENDED = '5c000000-0000-4000-8000-000000000002';
const DO_CLOSED = '5c000000-0000-4000-8000-000000000003';
const h = vi.hoisted(() => ({
  hidden: new Set<string>(),
  process: vi.fn(),
  prune: vi.fn(async () => 0),
  directory: [] as Array<{ id: string; status: string }>,
}));

vi.mock('@ebda/database', async () =>
  (await import('./helpers/database-mock')).databaseMock({
    extra: {
      // the real semantics: inside a job run the DO stores are hidden from the directory; `withoutHiddenStores` lifts it
      withHiddenStores: async (o: { hidden: Set<string> }, fn: () => Promise<unknown>) => {
        const prev = h.hidden;
        h.hidden = o.hidden;
        try {
          return await fn();
        } finally {
          h.hidden = prev;
        }
      },
      withoutHiddenStores: async (fn: () => Promise<unknown>) => {
        const prev = h.hidden;
        h.hidden = new Set();
        try {
          return await fn();
        } finally {
          h.hidden = prev;
        }
      },
      withReachLabel: (_l: string, fn: () => unknown) => fn(),
      storeDirectory: async (pred?: (s: { id: string; status: string }) => boolean) =>
        h.directory.filter(s => !h.hidden.has(s.id)).filter(s => (pred ? pred(s) : true)),
    },
  })
);
vi.mock('@api/lib/store-backend', () => ({
  doStoreIdSet: async () => new Set([DO_ACTIVE, DO_SUSPENDED, DO_CLOSED]),
}));
vi.mock('@api/lib/repo-factory', () => ({
  runInJobRepoScope: (fn: () => unknown) => fn(),
  storeRepo: async () => ({ backend: 'do' }),
  storeDb: async () => ({}),
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { createFunction: (options: unknown, handler: unknown) => ({ options, handler }) },
}));
vi.mock('@api/services/weekly-summary.service', () => ({
  processWeeklySummary: h.process,
  pruneWeeklyClaims: h.prune,
}));

import { weeklySummaryCron } from '@api/lib/inngest/functions/weekly-summary';
import { ALL_STORES_JOBS, jobDataClass } from '@api/lib/jobs/job-data';
import { guardedRun } from '@api/lib/jobs/do-guard';
import { storeDirectory } from '@ebda/database';

type Cron = {
  handler: (a: unknown) => Promise<{ stores: number; sent: number }>;
  options: { id: string };
};
const cron = weeklySummaryCron as unknown as Cron;
const step = {
  run: async <T>(_id: string, fn: () => Promise<T>): Promise<T> =>
    JSON.parse(JSON.stringify(await fn())),
};
const event = { name: 'inngest/scheduled.timer', data: { cron: 'TZ=Africa/Cairo 0 9 * * 6' } };

beforeEach(() => {
  h.process.mockReset().mockResolvedValue({ status: 'sent' });
  h.hidden = new Set();
  h.directory = [
    { id: DO_ACTIVE, status: 'active' },
    { id: DO_SUSPENDED, status: 'suspended' },
    { id: DO_CLOSED, status: 'inactive' },
  ];
  vi.stubEnv('JOBS_ON_DO', '1');
});

describe('weekly summary cron, production path (every store on its Durable Object)', () => {
  it('is classed so the run does not hide the DO stores', () => {
    expect(ALL_STORES_JOBS.has(cron.options.id)).toBe(true);
    expect(jobDataClass(cron.options.id)).toBe('ported');
  });

  it('the guarded run visits the eligible active DO store, and not the suspended or closed ones', async () => {
    const out = await guardedRun(cron.options as never, event as never, () =>
      cron.handler({ event, step })
    );
    expect(h.process.mock.calls.map(c => c[0])).toEqual([DO_ACTIVE]);
    expect(out).toMatchObject({ stores: 1, sent: 1 });
  });

  it('the plain directory inside the same guarded run sees no store at all (what the old code did)', async () => {
    const seen = await guardedRun(cron.options as never, event as never, () =>
      storeDirectory(() => true)
    );
    expect(seen).toEqual([]);
  });
});
