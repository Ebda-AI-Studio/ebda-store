/**
 * The dates of the timed mails to the owner. The series starts when the shop is opened: a shop that was still closed on day 1 used
 * to lose all of it. Runs the real job body with a clock that jumps to each date it waits for.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  trialEndsAt: null as string | null,
  openedAt: 0,
  now: 0,
  sent: [] as Array<{ kind: string; at: number; dueAt: number }>,
  handlers: {} as Record<string, (ctx: unknown) => Promise<unknown>>,
}));
vi.mock('@api/lib/jobs/store-db', () => ({ storeActiveForJob: async () => h.now >= h.openedAt }));
vi.mock('@api/services/lifecycle-emails.service', () => ({
  getEnrollment: async () => ({
    createdAt: '2026-12-01T09:00:00.000Z',
    trialEndsAt: h.trialEndsAt,
  }),
  processLifecycleEmail: async (_s: string, kind: string, o: { dueAt: Date }) => {
    h.sent.push({ kind, at: h.now, dueAt: o.dueAt.getTime() });
    return { status: 'sent' };
  },
}));
vi.mock('@api/lib/logger', () => ({ default: { warn: vi.fn() } }));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: {
    createFunction: (cfg: { id: string }, handler: (ctx: unknown) => Promise<unknown>) => {
      h.handlers[cfg.id] = handler;
      return { id: cfg.id };
    },
  },
}));
import '@api/lib/inngest/functions/lifecycle-emails';

const DAY = 86_400_000;
const CREATED = Date.parse('2026-12-01T09:00:00.000Z');
const RECAP = CREATED + 10 * DAY; // 4 days before the end of the 14-day trial

async function run(openedOnDay: number, data: Record<string, unknown> = {}) {
  h.openedAt = h.now = CREATED + openedOnDay * DAY;
  h.sent = [];
  const step = {
    run: async (_id: string, fn: () => unknown) => fn(),
    sleepUntil: async (_id: string, at: Date) => {
      h.now = Math.max(h.now, at.getTime());
    },
  };
  await h.handlers['lifecycle-emails']({
    event: {
      name: 'store/went-live',
      data: { storeId: 's1', liveAt: new Date(h.openedAt).toISOString(), ...data },
    },
    step,
  });
  return h.sent;
}
const days = (sent: typeof h.sent) =>
  Object.fromEntries(sent.map(s => [s.kind, (s.at - CREATED) / DAY]));

beforeEach(() => {
  h.trialEndsAt = new Date(CREATED + 14 * DAY).toISOString();
});

describe('dates of the timed mails to the owner', () => {
  it('a shop opened on the day it was made: days 1, 3, 5, 7 and the trial mail on day 10', async () => {
    expect(days(await run(0))).toEqual({
      add_products: 1,
      payment_shipping: 3,
      test_order: 5,
      share_link: 7,
      trial_recap: 10,
    });
  });

  it('a shop opened on day 3 gets the whole series, counted from day 3', async () => {
    expect(days(await run(3))).toEqual({
      add_products: 4,
      payment_shipping: 6,
      test_order: 8,
      trial_recap: 10,
      share_link: 12, // day 10 is the day of the trial mail
    });
  });

  it('whenever it is opened: all five, the trial mail on its own date, two days between any two, none before the opening', async () => {
    for (let quarter = 0; quarter <= 14 * 4; quarter++) {
      const opened = quarter / 4;
      const sent = await run(opened);
      const what = `opened on day ${opened}`;
      expect(sent.map(s => s.kind).sort(), what).toEqual(
        ['add_products', 'payment_shipping', 'share_link', 'test_order', 'trial_recap'].sort()
      );
      expect(sent.find(s => s.kind === 'trial_recap')!.dueAt, what).toBe(RECAP);
      // a setup mail is never late; the trial mail only when its date was before the opening (the service then leaves it out)
      for (const s of sent)
        expect(s.at - s.dueAt, what).toBe(
          s.kind === 'trial_recap' ? Math.max(0, h.openedAt - RECAP) : 0
        );
      const setup = sent.filter(s => s.kind !== 'trial_recap');
      for (const s of setup) expect(s.at, what).toBeGreaterThanOrEqual(h.openedAt + DAY);
      const due = sent.map(s => s.dueAt);
      for (let i = 1; i < due.length; i++)
        expect(due[i]! - due[i - 1]!, what).toBeGreaterThanOrEqual(2 * DAY);
    }
  });

  it('a run that was already waiting before this change keeps the dates it had', async () => {
    expect(days(await run(0, { liveAt: undefined }))).toEqual({
      add_products: 1,
      payment_shipping: 3,
      test_order: 5,
      share_link: 7,
      trial_recap: 10,
    });
  });
});
