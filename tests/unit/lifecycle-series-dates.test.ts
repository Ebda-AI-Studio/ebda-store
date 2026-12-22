/**
 * The dates of the timed mails to the owner. The setup mails start when the shop is opened: a shop that was still closed on day 1
 * used to lose all of them. The trial mail and the payment reminders come with the daily billing run. Runs the two real job bodies
 * with a clock that jumps to each date.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  trialEndsAt: null as string | null,
  now: 0,
  sent: [] as Array<{ kind: string; at: number; dueAt: number }>,
  trialMail: vi.fn(),
  /** how often the platform switch is still unreadable */
  unreadable: 0,
  /** how often the mail still fails to queue */
  queueDown: 0,
  order: [] as string[],
  handlers: {} as Record<string, (ctx: unknown) => Promise<unknown>>,
}));
vi.mock('@api/lib/jobs/store-db', () => ({ storeActiveForJob: async () => true }));
vi.mock('@api/services/lifecycle-emails.service', () => ({
  getEnrollment: async () => ({
    createdAt: '2026-12-01T09:00:00.000Z',
    trialEndsAt: h.trialEndsAt,
  }),
  processLifecycleEmail: async (_s: string, kind: string, o: { dueAt: Date }) => {
    if (h.unreadable > 0) {
      h.unreadable--;
      return { status: 'later' };
    }
    if (h.queueDown > 0) {
      h.queueDown--;
      return { status: 'failed', reason: 'ENQUEUE_FAILED' };
    }
    h.sent.push({ kind, at: h.now, dueAt: o.dueAt?.getTime() });
    return { status: 'sent' };
  },
}));
vi.mock('@api/services/billing/subscription-billing.service', () => ({
  expireStaleCheckouts: async () => 0,
  findDueSubscriptionIds: async () => ['due-1'],
  renewSubscription: async () => {
    h.order.push('renewed');
    return { action: 'charged' };
  },
}));
vi.mock('@api/services/billing/reminders.service', () => ({
  findReminderCandidates: async () => [],
  findGraceEndingCandidates: async () => [],
  sendDueReminder: vi.fn(),
  sendGraceEndingNotice: vi.fn(),
  findTrialMailCandidates: async () => ['t1', 't2'],
  sendTrialMail: h.trialMail,
}));
vi.mock('@api/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: {
    createFunction: (cfg: { id: string }, handler: (ctx: unknown) => Promise<unknown>) => {
      h.handlers[cfg.id] = handler;
      return { id: cfg.id };
    },
  },
}));
import '@api/lib/inngest/functions/lifecycle-emails';
import '@api/lib/inngest/functions/billing-renewal';

const DAY = 86_400_000;
const CREATED = Date.parse('2026-12-01T09:00:00.000Z');
const RECAP = CREATED + 10 * DAY; // 4 days before the end of the 14-day trial

const HOUR = 3_600_000;
const step = {
  run: async (_id: string, fn: () => unknown) => fn(),
  sleep: async (_id: string, ms: number | '1h') => {
    h.now += ms === '1h' ? HOUR : ms;
  },
  sleepUntil: async (_id: string, at: Date) => {
    h.now = Math.max(h.now, at.getTime());
  },
};
async function run(openedOnDay: number, data: Record<string, unknown> = {}) {
  const openedAt = (h.now = CREATED + openedOnDay * DAY);
  h.sent = [];
  await h.handlers['lifecycle-emails']!({
    event: {
      name: 'store/went-live',
      data: { storeId: 's1', liveAt: new Date(openedAt).toISOString(), ...data },
    },
    step,
  });
  return h.sent;
}
const days = (sent: typeof h.sent) =>
  Object.fromEntries(sent.map(s => [s.kind, (s.at - CREATED) / DAY]));

beforeEach(() => {
  h.trialEndsAt = new Date(CREATED + 14 * DAY).toISOString();
  h.order = [];
  h.unreadable = 0;
  h.queueDown = 0;
  h.trialMail.mockReset();
});

describe('dates of the setup mails to the owner', () => {
  const plain = { add_products: 1, payment_shipping: 3, test_order: 5, share_link: 7 };

  it('a shop opened on the day it was made: days 1, 3, 5, 7', async () => {
    expect(days(await run(0))).toEqual(plain);
  });

  it('a shop opened on day 3 gets the whole series, counted from day 3, away from the trial mail', async () => {
    expect(days(await run(3))).toEqual({
      add_products: 4,
      payment_shipping: 6,
      test_order: 8,
      share_link: 12, // day 10 is the day of the trial mail
    });
  });

  it('a shop without a trial (made by a super admin) gets days 1, 3, 5, 7 from the opening', async () => {
    h.trialEndsAt = null;
    expect(days(await run(20))).toEqual({
      add_products: 21,
      payment_shipping: 23,
      test_order: 25,
      share_link: 27,
    });
  });

  it('a run that was already waiting before this change keeps the dates it had', async () => {
    expect(days(await run(0, { liveAt: undefined }))).toEqual(plain);
  });

  it('whenever it is opened: all four, never late, and with the trial mail and the payment reminders at most 2 mails a day', async () => {
    const { reminderKindAt } = await vi.importActual<
      typeof import('../../apps/api/src/services/billing/reminders.service')
    >('../../apps/api/src/services/billing/reminders.service');
    const end = new Date(CREATED + 14 * DAY);
    // the daily run at 04:00 UTC: the trial mail in its one-day window, and each reminder the first time its kind is due
    const daily: Array<{ kind: string; at: number }> = [];
    for (let at = Date.parse('2026-12-01T04:00:00.000Z'); at < end.getTime() + 2 * DAY; at += DAY) {
      const left = end.getTime() - at;
      if (left > 3 * DAY && left <= 4 * DAY) daily.push({ kind: 'trial_recap', at });
      // after the end no reminder, but the mail about the overdue payment or the stopped orders, from the same run
      const kind = left <= 0 ? 'ended' : reminderKindAt(end, new Date(at));
      if (kind && !daily.some(d => d.kind === kind)) daily.push({ kind, at });
    }
    expect(daily.map(d => d.kind)).toEqual(['d7', 'trial_recap', 'd3', 'd1', 'ended']);
    const recapAt = daily.find(d => d.kind === 'trial_recap')!.at;
    expect(recapAt - RECAP).toBeGreaterThanOrEqual(0);
    const day = (at: number) => new Date(at).toISOString().slice(0, 10);

    for (let quarter = 0; quarter <= 14 * 4; quarter++) {
      const sent = [...(await run(quarter / 4))];
      const what = `opened on day ${quarter / 4}`;
      expect(sent, what).toHaveLength(4);
      for (const s of sent) {
        expect(s.at, what).toBe(s.dueAt);
        expect(s.at, what).toBeGreaterThanOrEqual(CREATED + (quarter / 4 + 1) * DAY);
        expect(day(s.at), what).not.toBe(day(recapAt));
      }
      for (let i = 1; i < sent.length; i++)
        expect(sent[i]!.dueAt - sent[i - 1]!.dueAt, what).toBeGreaterThanOrEqual(2 * DAY);
      const perDay = new Map<string, number>();
      for (const m of [...sent, ...daily]) perDay.set(day(m.at), (perDay.get(day(m.at)) ?? 0) + 1);
      expect(Math.max(...perDay.values()), what).toBeLessThanOrEqual(2);
    }
  });
});

describe('the platform switch cannot be read', () => {
  it('a setup mail is asked for again every 3 hours; the ones behind it keep their days', async () => {
    h.unreadable = 2;
    expect(days(await run(0))).toEqual({
      add_products: 1.25,
      payment_shipping: 3,
      test_order: 5,
      share_link: 7,
    });
  });

  it('for longer than a day: that mail is given up, the series goes on', async () => {
    h.unreadable = 9;
    expect(days(await run(0))).toEqual({ payment_shipping: 3, test_order: 5, share_link: 7 });
  });

  it('the first-order mail is asked for again too', async () => {
    h.unreadable = 1;
    h.sent = [];
    const event = { data: { storeId: 's1', orderId: 'o1' } };
    expect(await h.handlers['lifecycle-first-order']!({ event, step })).toEqual({ status: 'sent' });
    expect(h.sent).toHaveLength(1);
  });

  it('the trial mails are asked for again an hour later, at most 3 times, and only those that waited', async () => {
    const asked: string[] = [];
    const from = h.now;
    h.trialMail.mockImplementation(async (id: string) => {
      asked.push(`${(h.now - from) / HOUR} ${id}`);
      return id === 't1' ? 'sent' : 'later';
    });
    expect(await h.handlers['billing-renewal-daily']!({ step })).toMatchObject({ trialMails: 1 });
    expect(asked).toEqual(['0 t1', '0 t2', '1 t2', '2 t2', '3 t2']);
  });
});

describe('a mail that fails to queue (row 3996)', () => {
  it('is asked for again 3 hours later instead of being lost', async () => {
    h.queueDown = 1;
    expect(days(await run(0))).toEqual({
      add_products: 1.125,
      payment_shipping: 3,
      test_order: 5,
      share_link: 7,
    });
  });
});

describe('the trial mail in the daily billing run', () => {
  it('one that failed to queue is asked for again an hour later (row 3996)', async () => {
    let down = true;
    h.trialMail.mockImplementation(async (id: string) => {
      if (id === 't1' && down) {
        down = false;
        return 'failed';
      }
      return 'sent';
    });
    expect(await h.handlers['billing-renewal-daily']!({ step })).toMatchObject({ trialMails: 2 });
    expect(h.trialMail).toHaveBeenCalledTimes(3);
  });

  it('comes after the renewals, and one that fails stops neither the run nor the next one', async () => {
    h.trialMail.mockImplementation(async (id: string) => {
      h.order.push(id);
      if (id === 't1') throw new Error('identity down');
      return 'sent';
    });
    expect(await h.handlers['billing-renewal-daily']!({ step })).toMatchObject({
      examined: 1,
      trialMails: 1,
    });
    expect(h.order).toEqual(['renewed', 't1', 't2']);
  });
});
