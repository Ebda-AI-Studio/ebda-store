import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';

// Weekly summary cron (register row 3263), selection on workerd + the REAL platform D1 directory: only ACTIVE stores are visited
// (a suspended or closed store is not even looked at) and one store throwing never stops the run or the stores after it.
// The per-store rules (first delivered order, nothing to report, opt-out) are in weekly-summary-claim-d1.test.ts.
const h = vi.hoisted(() => ({
  handlers: {} as Record<string, (ctx: unknown) => Promise<unknown>>,
  process: vi.fn(),
  prune: vi.fn(async () => 0),
}));
vi.mock('../src/lib/inngest/client', () => ({
  inngest: {
    createFunction: (cfg: { id: string }, handler: (ctx: unknown) => Promise<unknown>) => {
      h.handlers[cfg.id] = handler;
      return { id: cfg.id };
    },
  },
}));
vi.mock('../src/services/weekly-summary.service', () => ({
  processWeeklySummary: h.process,
  pruneWeeklyClaims: h.prune,
}));

await import('../src/lib/inngest/functions/weekly-summary');

const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };
const step = { run: async (_name: string, fn: () => unknown) => fn() };
const ID = (n: string) => `5c000000-0000-4000-8000-0000000000${n}`;
const STORES: Array<[string, string]> = [
  [ID('01'), 'active'],
  [ID('02'), 'suspended'],
  [ID('03'), 'inactive'],
  [ID('04'), 'active'],
  [ID('05'), 'active'],
];

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  for (const [id, status] of STORES)
    await e.PLATFORM_DB.prepare(
      "INSERT INTO stores (id, name, slug, owner_id, status, storage_backend) VALUES (?1, ?1, ?1, ?2, ?3, 'do')"
    )
      .bind(id, `owner-${id}`, status)
      .run();
});
beforeEach(() => {
  h.process.mockReset().mockResolvedValue({ status: 'sent' });
});

const run = () =>
  h.handlers['weekly-summary-cron']({ event: { data: {} }, step }) as Promise<
    Record<string, number>
  >;

describe('weekly summary cron selection (real D1 directory)', () => {
  it('visits only the active stores: a suspended or closed store is not looked at', async () => {
    const out = await run();
    const visited = h.process.mock.calls.map(c => c[0]).sort();
    expect(visited).toEqual([ID('01'), ID('04'), ID('05')]);
    expect(out.stores).toBe(3);
    expect(out.sent).toBe(3);
    expect(h.prune).toHaveBeenCalledTimes(1);
  });

  it('one store failing never fails the run or the stores after it', async () => {
    h.process.mockImplementation(async (id: string) => {
      if (id === ID('04')) throw new Error('a broken read');
      return { status: id === ID('05') ? 'skipped' : 'sent' };
    });
    const out = await run();
    expect(h.process).toHaveBeenCalledTimes(3); // 05 ran after 04 threw
    expect(out).toMatchObject({ stores: 3, sent: 1, skipped: 1, error: 1 });
  });

  it('an alarm run for one store visits that store only (and only when it is active)', async () => {
    await h.handlers['weekly-summary-cron']({
      event: { data: { alarm: true, storeId: ID('04') } },
      step,
    });
    expect(h.process.mock.calls.map(c => c[0])).toEqual([ID('04')]);
    h.process.mockClear();
    await h.handlers['weekly-summary-cron']({
      event: { data: { alarm: true, storeId: ID('02') } },
      step,
    });
    expect(h.process).not.toHaveBeenCalled();
  });
});
