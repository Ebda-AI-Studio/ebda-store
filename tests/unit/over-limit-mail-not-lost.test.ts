/**
 * The over-order-limit mail to a shop owner was sent from inside an order, after the month was marked: a run that stopped in
 * between lost it for the month, and the shop was still blocked seven days later. The month is still marked first; the mail is
 * now a job of its own, handed over by every over-limit order under one run id. The real dispatch and job id are used here,
 * with a stand-in for the Cloudflare bindings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  month: null as Date | null,
  markedAt: null as Date | null,
  mail: vi.fn(async (_s: string, _m: unknown, _l: string) => undefined),
  inApp: vi.fn(),
}));

vi.mock('@ebda/database', async importOriginal => {
  const row = () => ({ ordersOverLimitMonth: h.month, ordersOverLimitNotifiedAt: h.markedAt });
  const tx = {
    storeSubscription: {
      findUnique: async () => row(),
      upsert: async () => row(),
      updateMany: async (a: {
        data: { ordersOverLimitMonth: Date; ordersOverLimitNotifiedAt: Date };
      }) => {
        if (h.month?.getTime() === a.data.ordersOverLimitMonth.getTime()) return { count: 0 };
        h.month = a.data.ordersOverLimitMonth;
        h.markedAt = a.data.ordersOverLimitNotifiedAt;
        return { count: 1 };
      },
    },
    store: { findUnique: async () => ({ name: 'Acme', settings: {}, ownerId: 'u1' }) },
  };
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    withStore: async (_s: string, fn: (t: unknown) => unknown) => fn(tx),
  };
});
vi.mock('@api/lib/repo-factory', () => ({
  storeRepo: async () => ({
    backend: 'do',
    db: {
      order: { count: async () => 3 },
      store: { findUnique: async () => ({ isDemo: false }) },
    },
  }),
  storeDb: async () => ({}),
}));
vi.mock('@api/services/plan-entitlements', () => ({
  getEntitlements: async () => ({
    subscribedPlanCode: 'free',
    planNameEn: 'Free',
    planNameAr: 'Free',
    limits: { maxOrdersPerMonth: 2 },
  }),
  parseLimits: () => ({}),
}));
vi.mock('@api/services/email.service', () => ({
  EmailService: { sendPlanLimitReached: h.mail },
}));
vi.mock('@api/lib/identity-client', () => ({
  getAccountState: async () => ({ email: 'owner@example.com' }),
}));
vi.mock('@api/services/socket.service', () => ({ socketService: { notifyStore: h.inApp } }));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => 'sent') }));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { clearCfBindings, setCfBindings } from '@api/cf/bindings';
import { planLimitOwnerMail } from '@api/lib/inngest/functions/plan-limit-owner-mail';
import { inngest } from '@api/lib/inngest/client';
import { assertOrderAllowed, noteOrderCreated } from '@api/services/plan-limit.service';
import { regionYearMonth } from '@ebda/shared';

const starts = vi.spyOn(inngest, 'send');
/** One over-limit order, then the job starts it did not wait for. */
const order = async () => {
  const out = await noteOrderCreated('s1');
  await Promise.allSettled(starts.mock.results.map(r => r.value as Promise<unknown>));
  return out;
};

type Run = { id: string; params: { event: { name: string; data: unknown } } };
const runs = new Map<string, Run>();
let failStarts = 0;
/** The Workflows binding: one instance per id, a second create of the same id is refused. */
const create = async (run: Run) => {
  if (failStarts > 0) {
    failStarts--;
    throw new Error('workflows unavailable');
  }
  if (runs.has(run.id)) throw new Error('instance already exists');
  runs.set(run.id, run);
  return { id: run.id };
};
/** What the Workflow does with each instance. */
const runJobs = async () => {
  for (const r of runs.values())
    await planLimitOwnerMail.handler({
      event: r.params.event as never,
      step: { run: (_name: string, fn: () => unknown) => fn() } as never,
      runId: r.id,
      attempt: 0,
    });
};

beforeEach(() => {
  vi.clearAllMocks();
  h.month = null;
  h.markedAt = null;
  runs.clear();
  failStarts = 0;
  setCfBindings({ JOBS_WORKFLOW: { create }, JOBS_QUEUE: { send: vi.fn() } } as never);
});
afterEach(() => clearCfBindings());

describe('the over-order-limit mail', () => {
  it('is not sent by the order: the month is marked and the order goes on', async () => {
    await expect(order()).resolves.toEqual({ over: true });

    expect(h.mail).not.toHaveBeenCalled();
    expect(h.month).not.toBeNull();
    expect(runs.size).toBe(1);
  });

  it('goes out once when the run that marked the month stopped before handing it over', async () => {
    // the state such a stop leaves behind: marked, nothing handed over
    h.month = new Date(`${regionYearMonth(new Date())}-01T00:00:00.000Z`);
    h.markedAt = new Date(Date.now() - 60_000);

    await order();
    await order();
    await runJobs();

    expect(h.mail).toHaveBeenCalledTimes(1);
    expect(h.mail.mock.calls[0]![1]).toMatchObject({ to: 'owner@example.com', limit: 2, used: 3 });
  });

  it('is handed over by the order gate itself for a month already marked', async () => {
    h.month = new Date(`${regionYearMonth(new Date())}-01T00:00:00.000Z`);
    h.markedAt = new Date(Date.now() - 60_000);

    await assertOrderAllowed('s1');
    await Promise.allSettled(starts.mock.results.map(r => r.value as Promise<unknown>));

    expect(runs.size).toBe(1);
  });

  it('is one mail and one in-app notice for two orders at once', async () => {
    await Promise.all([order(), order()]);
    await order();
    await runJobs();

    expect(h.mail).toHaveBeenCalledTimes(1);
    expect(h.inApp).toHaveBeenCalledTimes(1);
  });

  it('is handed over by the next order when the hand-over failed', async () => {
    failStarts = 1;
    await order();
    expect(runs.size).toBe(0);

    await order();
    await runJobs();

    expect(h.mail).toHaveBeenCalledTimes(1);
  });

  it('is not handed over again once the mark is a week old', async () => {
    await order();
    runs.clear();
    h.markedAt = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);

    await order();

    expect(runs.size).toBe(0);
  });

  it('fails the job when the send fails, so it is retried and then alerted', async () => {
    h.mail.mockRejectedValueOnce(new Error('provider refused'));
    await order();

    await expect(runJobs()).rejects.toThrow('provider refused');
    expect(planLimitOwnerMail.options.retries).toBe(10);
  });
});
