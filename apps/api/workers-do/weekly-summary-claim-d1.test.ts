import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';

// Weekly summary (register row 3263) on workerd + the REAL platform D1: the once-per-week claim and the per-store rules.
//  - the claim is ONE atomic insert-or-skip of a unique `system_settings` key: of concurrent runs exactly one sends; a failed send
//    gives the week back; the next ISO week is a new claim; another store is its own;
//  - closed / suspended / opted-out / nothing-to-report / before the first delivered order: no mail and NO claim row (the week stays free).
// Red proof (see the PR): making `claimWeek` answer true without the insert fails "the second run in the same week sends nothing".
const h = vi.hoisted(() => ({
  send: vi.fn(),
  optedOut: false,
  delivered: true,
  numbers: { orders: 3, delivered: 2, cashWithCourier: 125000 as number | null, waiting: 1 },
  owner: { status: 'active', email: 'owner@example.test', emailVerified: true } as Record<
    string,
    unknown
  > | null,
}));
vi.mock('../src/services/email.service', () => ({ EmailService: { sendWeeklySummary: h.send } }));
vi.mock('../src/lib/identity-client', () => ({ getAccountState: vi.fn(async () => h.owner) }));
vi.mock('../src/lib/demo-store', () => ({ isDemoStore: vi.fn(async () => false) }));
vi.mock('../src/services/lifecycle-emails.service', () => ({
  isOptedOut: vi.fn(async () => h.optedOut),
}));
vi.mock('../src/lib/lifecycle-unsubscribe-token', () => ({
  lifecycleUnsubscribeUrl: (id: string) => `https://x.test/unsub/${id}`,
}));
vi.mock('../src/lib/jobs/store-db', () => ({
  runInStoreCtx: async (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('../src/services/merchant-summary-numbers', () => ({
  hasDeliveredOrder: vi.fn(async () => h.delivered),
  merchantNumbers: vi.fn(async () => h.numbers),
  nothingToReport: (n: {
    orders: number;
    delivered: number;
    waiting: number;
    cashWithCourier: number | null;
  }) => n.orders === 0 && n.delivered === 0 && n.waiting === 0 && !n.cashWithCourier,
}));

const {
  processWeeklySummary,
  claimWeek,
  releaseWeek,
  pruneWeeklyClaims,
  cairoWeekKey,
  weeklyClaimKey,
} = await import('../src/services/weekly-summary.service');

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<import('../src/cf/store-do/store-do').StoreDO>;
};
const MON = new Date('2027-03-01T07:00:00.000Z'); // Monday 09:00 Cairo, ISO week 2027-W09
const NEXT_MON = new Date('2027-03-08T07:00:00.000Z'); // the week after
let seq = 0;

async function store(status = 'active'): Promise<string> {
  const id = `5d000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, status, storage_backend, currency) VALUES (?1, 'Amelia', ?1, ?2, ?3, 'do', 'EGP')"
  )
    .bind(id, `owner-${id}`, status)
    .run();
  // the store record is split between the platform D1 row above and the store's own Durable Object profile
  await e.STORE_DO.get(e.STORE_DO.idFromName(id)).seed({
    products: [],
    store: {
      id,
      slug: id,
      name: 'Amelia',
      currency: 'EGP',
      ownerId: `owner-${id}`,
      createdAt: MON.getTime(),
      updatedAt: MON.getTime(),
    },
  });
  return id;
}
const claims = async (id: string) =>
  (
    await e.PLATFORM_DB.prepare('SELECT key FROM system_settings WHERE instr(key, ?1) = 1')
      .bind(`weekly-summary:${id}:`)
      .all()
  ).results.map(r => r.key as string);

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
});
beforeEach(() => {
  h.send.mockReset().mockResolvedValue(undefined);
  h.optedOut = false;
  h.delivered = true;
  h.numbers = { orders: 3, delivered: 2, cashWithCourier: 125000, waiting: 1 };
  h.owner = { status: 'active', email: 'owner@example.test', emailVerified: true };
});

describe('the ISO week key', () => {
  it('is the Cairo calendar week, Monday-based', () => {
    expect(cairoWeekKey(MON)).toBe('2027-W09');
    expect(cairoWeekKey(new Date('2027-03-07T22:30:00.000Z'))).toBe('2027-W10'); // Sunday 22:30Z = Monday 00:30 Cairo (UTC+2)
    expect(cairoWeekKey(new Date('2026-12-31T12:00:00.000Z'))).toBe('2026-W53');
    expect(cairoWeekKey(new Date('2027-01-03T12:00:00.000Z'))).toBe('2026-W53');
    expect(cairoWeekKey(new Date('2027-01-04T12:00:00.000Z'))).toBe('2027-W01');
  });
});

describe('once per week per store (real D1 claim)', () => {
  it('the first run sends; the second run in the same week sends nothing', async () => {
    const id = await store();
    expect(await processWeeklySummary(id, { now: MON })).toEqual({ status: 'sent' });
    expect(await processWeeklySummary(id, { now: new Date(MON.getTime() + 3_600_000) })).toEqual({
      status: 'duplicate',
    });
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(await claims(id)).toEqual([weeklyClaimKey(id, '2027-W09')]);
  });

  it('two runs at the same moment (a duplicate cron tick): exactly one sends', async () => {
    const id = await store();
    const out = await Promise.all([
      processWeeklySummary(id, { now: MON }),
      processWeeklySummary(id, { now: MON }),
    ]);
    expect(out.map(o => o.status).sort()).toEqual(['duplicate', 'sent']);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('the next week sends again; another store has its own week', async () => {
    const a = await store();
    const b = await store();
    expect((await processWeeklySummary(a, { now: MON })).status).toBe('sent');
    expect((await processWeeklySummary(b, { now: MON })).status).toBe('sent');
    expect((await processWeeklySummary(a, { now: NEXT_MON })).status).toBe('sent');
    expect(h.send).toHaveBeenCalledTimes(3);
  });

  it('a send that fails gives the week back, so the next run can send', async () => {
    const id = await store();
    h.send.mockRejectedValueOnce(new Error('queue down'));
    expect(await processWeeklySummary(id, { now: MON })).toEqual({
      status: 'failed',
      reason: 'ENQUEUE_FAILED',
    });
    expect(await claims(id)).toEqual([]);
    expect((await processWeeklySummary(id, { now: MON })).status).toBe('sent');
  });

  it('claimWeek directly: concurrent claims have one winner; release frees it; prune drops only old rows', async () => {
    const id = await store();
    const wins = await Promise.all([
      claimWeek(id, '2027-W20'),
      claimWeek(id, '2027-W20'),
      claimWeek(id, '2027-W20'),
    ]);
    expect(wins.filter(w => w === true)).toHaveLength(1);
    await releaseWeek(id, '2027-W20');
    expect(await claimWeek(id, '2027-W20')).toBe(true);
    await e.PLATFORM_DB.prepare('UPDATE system_settings SET created_at = ?1 WHERE key = ?2')
      .bind(Date.now() - 90 * 86_400_000, weeklyClaimKey(id, '2027-W20'))
      .run();
    expect(await claimWeek(id, '2027-W21')).toBe(true);
    expect(await pruneWeeklyClaims(new Date())).toBeGreaterThanOrEqual(1);
    expect(await claims(id)).toEqual([weeklyClaimKey(id, '2027-W21')]);
  });
});

describe('who gets nothing (and no claim is left behind)', () => {
  const none = async (id: string, now = MON) => {
    const r = await processWeeklySummary(id, { now });
    expect(h.send).not.toHaveBeenCalled();
    expect(await claims(id)).toEqual([]);
    return r;
  };

  it('a suspended store and a closed store', async () => {
    expect(await none(await store('suspended'))).toEqual({
      status: 'skipped',
      reason: 'store_not_active',
    });
    expect(await none(await store('inactive'))).toEqual({
      status: 'skipped',
      reason: 'store_not_active',
    });
  });

  it('a store before its first delivered order', async () => {
    h.delivered = false;
    expect(await none(await store())).toEqual({
      status: 'skipped',
      reason: 'no_delivered_order_yet',
    });
  });

  it('a week with nothing to report: no email, and the week stays free for a later run', async () => {
    h.numbers = { orders: 0, delivered: 0, cashWithCourier: 0, waiting: 0 };
    const id = await store();
    expect(await none(id)).toEqual({ status: 'skipped', reason: 'nothing_to_report' });
    h.numbers = { orders: 1, delivered: 0, cashWithCourier: null, waiting: 0 };
    expect((await processWeeklySummary(id, { now: MON })).status).toBe('sent');
  });

  it('an owner who unsubscribed', async () => {
    h.optedOut = true;
    expect(await none(await store())).toEqual({ status: 'skipped', reason: 'opted_out' });
  });

  it('an owner with no verified address', async () => {
    h.owner = { status: 'active', email: 'o@example.test', emailVerified: false };
    expect(await none(await store())).toEqual({ status: 'skipped', reason: 'no_recipient' });
  });

  it('the platform switch off', async () => {
    await e.PLATFORM_DB.prepare(
      "INSERT OR REPLACE INTO system_settings (id, key, value, category) VALUES ('sw1', 'owner_mails', '{\"enabled\":false}', 'email')"
    ).run();
    const { OWNER_MAILS_SETTING_KEY } = await import('@ebda/shared');
    await e.PLATFORM_DB.prepare('UPDATE system_settings SET key = ?1 WHERE id = ?2')
      .bind(OWNER_MAILS_SETTING_KEY, 'sw1')
      .run();
    try {
      expect(await none(await store())).toEqual({ status: 'skipped', reason: 'series_off' });
    } finally {
      await e.PLATFORM_DB.prepare('DELETE FROM system_settings WHERE id = ?1').bind('sw1').run();
    }
  });
});

describe('what is sent', () => {
  it('the numbers, the language of the store and the unsubscribe link', async () => {
    const id = await store();
    await processWeeklySummary(id, { now: MON });
    const [data, lang] = h.send.mock.calls[0];
    expect(data).toMatchObject({
      to: 'owner@example.test',
      storeName: 'Amelia',
      orders: 3,
      delivered: 2,
      waiting: 1,
      cashWithCourier: 125000,
      currency: 'EGP',
      unsubscribeUrl: `https://x.test/unsub/${id}`,
    });
    expect(lang).toBe('ar');
  });
});
