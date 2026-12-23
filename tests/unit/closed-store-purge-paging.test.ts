/**
 * The closed-store purge reaches EVERY closed store, not only the oldest 500. A store kept seven years for its tax documents
 * stays on the list all that time, so with one capped list 500 such stores would hide every store closed after them.
 * Driven through the real job and the real list query, on rows of the real platform D1 schema. Dry run: nothing is sent or wiped.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  /** stores with a tax document issued last year: they must be kept */
  kept: new Set<string>(),
  visited: [] as string[],
  wouldNotify: [] as string[],
  warned: [] as string[],
}));
vi.mock('@api/services/platform/billing-d1', () => ({
  d1All: async (sql: string, ...p: unknown[]) =>
    (h.db as DatabaseSync).prepare(sql).all(...(p as never[])),
  d1Run: async () => {
    throw new Error('a dry run writes nothing');
  },
}));
vi.mock('@api/services/storage.service', () => ({
  StorageService: {
    getPrivate: async () => {
      throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    },
    putPrivateAt: async () => {
      throw new Error('a dry run records no notice');
    },
  },
}));
vi.mock('@api/services/platform-mailer', () => ({
  sendClosedStorePurgeNoticeEmail: async () => {
    throw new Error('a dry run sends no mail');
  },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('@api/lib/identity-client', () => ({ getAccountsBrief: async () => [] }));
vi.mock('@api/lib/store-proof-files', () => ({ deleteStoreProofFiles: vi.fn() }));
vi.mock('@api/services/r2-cleanup.service', () => ({
  r2KeyBelongsToStore: vi.fn(),
  urlToR2Key: vi.fn(),
}));
vi.mock('@api/lib/store-backend', () => ({
  storeDo: (id: string) => ({
    closedFiscalPage: async () => {
      h.visited.push(id);
      return {
        ok: true,
        data: h.kept.has(id)
          ? { rows: [], count: 1, lastIssuedAt: Date.now() - 365 * 86_400_000 }
          : { rows: [], count: 0, lastIssuedAt: null },
      };
    },
  }),
}));
vi.mock('@api/lib/logger', () => ({
  default: {
    info: (f: { storeId?: string }, m: string) => {
      if (/would notify/.test(String(m)) && f.storeId) h.wouldNotify.push(f.storeId);
    },
    warn: (_f: unknown, m: string) => void h.warned.push(m),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { createFunction: (options: unknown, handler: unknown) => ({ options, handler }) },
}));

import { closedStorePurge } from '@api/lib/inngest/functions/closed-store-purge';

const DAY = 86_400_000;
const CAP = 500;
type Ev = { name: string; data?: Record<string, unknown> };
type Job = {
  options: { triggers: Array<{ event?: string }> };
  handler: (a: unknown) => Promise<{ done: boolean; tally: Record<string, number> }>;
};
const job = closedStorePurge as unknown as Job;

function platform(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const dir = path.resolve(__dirname, '../../packages/cf-schema/migrations/platform');
  for (const f of fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.sql'))
    .sort())
    db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  db.exec('PRAGMA foreign_keys = OFF');
  return db;
}
function close(id: string, closedAt: number) {
  const db = h.db as DatabaseSync;
  const cols = db.prepare('PRAGMA table_info("stores")').all() as Array<{
    name: string;
    type: string;
    notnull: number;
    dflt_value: unknown;
  }>;
  const row: Record<string, unknown> = {
    id,
    slug: `slug-${id}`,
    owner_id: 'o',
    deleted_at: closedAt,
    storage_backend: 'do',
  };
  for (const c of cols)
    if (!(c.name in row) && c.notnull && c.dflt_value == null)
      row[c.name] = /INT/i.test(c.type) ? 1 : 'x';
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO stores (${names.map(n => `"${n}"`).join(',')}) VALUES (${names.map(() => '?').join(',')})`
  ).run(...(Object.values(row) as never[]));
}
/** Runs the job, then every follow-up run it queued for itself, as the jobs queue does. */
async function runToTheEnd() {
  const queue: Ev[] = [{ name: 'inngest/scheduled.timer', data: { cron: '17 2 * * *' } }];
  const results: Array<{ done: boolean; tally: Record<string, number> }> = [];
  while (queue.length > 0) {
    if (results.length > 10) throw new Error('the job keeps queueing itself');
    results.push(
      await job.handler({
        event: queue.shift(),
        step: {
          run: async (_id: string, fn: () => unknown) => fn(),
          sendEvent: async (_id: string, ev: Ev) => void queue.push(ev),
        },
      })
    );
  }
  return results;
}

beforeEach(() => {
  h.db = platform();
  h.kept.clear();
  h.visited.length = 0;
  h.wouldNotify.length = 0;
  h.warned.length = 0;
  vi.stubEnv('CLOSED_STORE_PURGE_LIVE', '');
});

describe('closed-store purge past one page', () => {
  it('500 stores kept for their tax documents do not hide the store closed after them', async () => {
    const start = Date.now() - 200 * DAY;
    for (let i = 0; i < CAP; i++) {
      const id = `kept-${String(i).padStart(4, '0')}`;
      close(id, start + i);
      h.kept.add(id);
    }
    close('late', Date.now() - 120 * DAY); // no tax document: due 90 days after closing
    const runs = await runToTheEnd();
    expect(h.wouldNotify).toEqual(['late']);
    // the first run says it is not finished, the last one says it is
    expect(runs.map(r => r.done)).toEqual([false, true]);
    expect(h.warned.some(m => /more closed stores remain/.test(m))).toBe(true);
  });

  it('stores closed in the same millisecond are each visited exactly once', async () => {
    const at = Date.now() - 120 * DAY;
    for (let i = 0; i < CAP + 1; i++) close(`s-${String(i).padStart(4, '0')}`, at);
    await runToTheEnd();
    expect(h.visited).toHaveLength(CAP + 1);
    expect(new Set(h.visited).size).toBe(CAP + 1);
  });

  it('one page is one finished run', async () => {
    close('only', Date.now() - 120 * DAY);
    expect((await runToTheEnd()).map(r => r.done)).toEqual([true]);
  });

  it('listens to the event it queues for itself', () => {
    expect(job.options.triggers.map(t => t.event)).toContain('closed-store-purge/continue');
  });
});
