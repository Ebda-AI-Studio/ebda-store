/**
 * The weekly summary email to the shop owner (register row 3263): after the shop's FIRST DELIVERED ORDER, once a week, three numbers
 * (orders, delivered, orders waiting; no courier-cash line: no trustworthy figure exists). Nothing to report = no email.
 *
 * Reuse, not a parallel system:
 *  - recipient, consent and platform switch are the lifecycle mails' own: the owner's verified address from the identity service,
 *    the same one-click unsubscribe (`optout` row, `isOptedOut`) and the same super-admin switch (`getOwnerMailsSwitch`);
 *  - the numbers come from the dashboard's own functions (`merchantNumbers`), never a second calculation;
 *  - a closed, suspended or demo store gets nothing.
 *
 * Once per week per store: the run WINS a claim row before it sends. The claim is one atomic insert-or-skip of a unique
 * `system_settings` key (`weekly-summary:<store>:<ISO week>`, the same primitive the signup trial uses): of two runs, retries or
 * duplicate cron ticks only the one that created the row sends. A send that fails gives the claim back so the next run may retry.
 * A skip writes nothing, so a store that had nothing to say this week is looked at again next week.
 */
import { withStore } from '@ebda/database';
import { config } from '../config';
import { getAccountState } from '../lib/identity-client';
import { isDemoStore } from '../lib/demo-store';
import { lookupStore } from '../lib/definer';
import { runInStoreCtx } from '../lib/jobs/store-db';
import { lifecycleUnsubscribeUrl } from '../lib/lifecycle-unsubscribe-token';
import logger from '../lib/logger';
import { platformDb } from '../lib/platform-db';
import { EmailService } from './email.service';
import { isOptedOut } from './lifecycle-emails.service';
import { getOwnerMailsSwitch } from './owner-mails-switch.service';
import { hasDeliveredOrder, merchantNumbers, nothingToReport } from './merchant-summary-numbers';

type WeeklyResult =
  | { status: 'sent' }
  | { status: 'skipped'; reason: string }
  | { status: 'duplicate' }
  | { status: 'failed'; reason: string }
  /** Something needed to decide could not be read: nothing sent, nothing recorded, the next run asks again. */
  | { status: 'later'; reason: string };

const WEEKLY_SUMMARY_CATEGORY = 'weekly-summary';
const WEEK_MS = 7 * 86_400_000;
/** Claim rows older than this are deleted (they only exist to stop a second mail in the same week). */
const CLAIM_KEEP_DAYS = 60;

// LAZY-LOAD-COST-STANDARD-1221: built on first use, never at import (a time-zone Intl.DateTimeFormat costs ~20 ms of Worker startup).
let cairoDayFormat: Intl.DateTimeFormat | undefined;
const CAIRO_DAY = {
  format: (d: Date) =>
    (cairoDayFormat ??= new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })).format(d),
};

/** The ISO week (`2026-W51`) of the Cairo calendar day `now` falls on: Monday-based, the same for every run of that week. */
// pq-allow(unused-export): test seam, imported by apps/api/workers-do/weekly-summary-claim-d1.test.ts
export function cairoWeekKey(now: Date): string {
  const [y, m, d] = CAIRO_DAY.format(now).split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d));
  const dow = day.getUTCDay() || 7; // Mon=1 .. Sun=7
  day.setUTCDate(day.getUTCDate() + 4 - dow); // the Thursday of this ISO week decides its year
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

// pq-allow(unused-export): test seam, imported by apps/api/workers-do/weekly-summary-claim-d1.test.ts
export const weeklyClaimKey = (storeId: string, week: string) =>
  `weekly-summary:${storeId}:${week}`;

/**
 * Win the (store, week) claim: ONE atomic insert-or-skip. `true` only for the run that created the row. `undefined` = the claim
 * store is not reachable (no platform binding / a D1 error): the caller does NOT send, the next run asks again.
 */
// pq-allow(unused-export): test seam, imported by apps/api/workers-do/weekly-summary-claim-d1.test.ts
export async function claimWeek(storeId: string, week: string): Promise<boolean | undefined> {
  try {
    const db = await platformDb();
    if (!db) return undefined;
    const { count } = await db.systemSetting.createMany({
      data: [
        {
          key: weeklyClaimKey(storeId, week),
          value: { at: new Date().toISOString() },
          category: WEEKLY_SUMMARY_CATEGORY,
          isPublic: false,
        },
      ],
      skipDuplicates: true,
    });
    return count > 0;
  } catch (err) {
    logger.error({ err, storeId, week }, '[weekly-summary] claim failed; not sending');
    return undefined;
  }
}

/** Give back a claim THIS run created, after its send failed. Never throws. */
// pq-allow(unused-export): test seam, imported by apps/api/workers-do/weekly-summary-claim-d1.test.ts
export async function releaseWeek(storeId: string, week: string): Promise<void> {
  try {
    const db = await platformDb();
    await db?.systemSetting.deleteMany({ where: { key: weeklyClaimKey(storeId, week) } });
  } catch (err) {
    logger.error({ err, storeId, week }, '[weekly-summary] could not give the claim back');
  }
}

/** Housekeeping: drop claim rows older than CLAIM_KEEP_DAYS. Never throws. */
export async function pruneWeeklyClaims(now: Date = new Date()): Promise<number> {
  try {
    const db = await platformDb();
    if (!db) return 0;
    const cutoff = new Date(now.getTime() - CLAIM_KEEP_DAYS * 86_400_000);
    const { count } = await db.systemSetting.deleteMany({
      where: { category: WEEKLY_SUMMARY_CATEGORY, createdAt: { lt: cutoff } },
    });
    return count;
  } catch (err) {
    logger.warn({ err }, '[weekly-summary] prune failed');
    return 0;
  }
}

export async function processWeeklySummary(
  storeId: string,
  opts: { now?: Date } = {}
): Promise<WeeklyResult> {
  const now = opts.now ?? new Date();
  // Closed (`inactive`), suspended and every other non-active status: nothing. Read from the platform directory, uncached (a send is
  // a write path: a store suspended a minute ago stops on the next run), as `storeActiveForJob` does.
  if (!(await lookupStore({ id: storeId }, ['active'])))
    return { status: 'skipped', reason: 'store_not_active' };
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({
      where: { id: storeId },
      select: { name: true, status: true, settings: true, ownerId: true, currency: true },
    })
  );
  if (!store) return { status: 'skipped', reason: 'store_missing' };
  if (store.status !== 'active') return { status: 'skipped', reason: 'store_not_active' };
  if (await isDemoStore(storeId)) return { status: 'skipped', reason: 'demo_store' };
  if (await isOptedOut(storeId)) return { status: 'skipped', reason: 'opted_out' };

  const owner = await getAccountState(store.ownerId);
  if (owner?.status !== 'active') return { status: 'skipped', reason: 'owner_not_active' };
  if (!owner.email || !owner.emailVerified) return { status: 'skipped', reason: 'no_recipient' };

  let switchOn: boolean;
  try {
    switchOn = (await getOwnerMailsSwitch()).enabled;
  } catch (err) {
    logger.error({ err, storeId }, '[weekly-summary] platform switch unreadable, not sent');
    return { status: 'later', reason: 'switch_unreadable' };
  }
  if (!switchOn) return { status: 'skipped', reason: 'series_off' };

  // Every read comes before the claim: a read that fails after it would leave the week claimed with no mail sent.
  const numbers = await runInStoreCtx(storeId, async () => {
    if (!(await hasDeliveredOrder(storeId))) return null;
    return merchantNumbers(storeId, {
      startDate: new Date(now.getTime() - WEEK_MS),
      endDate: now,
    });
  });
  if (!numbers) return { status: 'skipped', reason: 'no_delivered_order_yet' };
  if (nothingToReport(numbers)) return { status: 'skipped', reason: 'nothing_to_report' };

  const week = cairoWeekKey(now);
  const won = await claimWeek(storeId, week);
  if (won === undefined) return { status: 'later', reason: 'claim_unavailable' };
  if (!won) return { status: 'duplicate' };

  const lang: 'ar' | 'en' =
    (store.settings as { defaultLanguage?: string } | null)?.defaultLanguage === 'en' ? 'en' : 'ar';
  try {
    await EmailService.sendWeeklySummary(
      {
        to: owner.email,
        storeName: store.name,
        orders: numbers.orders,
        delivered: numbers.deliveredInWindow, // delivered IN the week, not "placed in the week and now delivered"
        waiting: numbers.waiting,
        currency: store.currency ?? 'EGP',
        dashboardUrl: `${(config.adminUrl ?? '').replace(/\/$/, '')}/stores/${storeId}`,
        unsubscribeUrl: lifecycleUnsubscribeUrl(storeId),
      },
      lang
    );
  } catch (err) {
    logger.warn({ err, storeId, week }, '[weekly-summary] enqueue failed');
    await releaseWeek(storeId, week);
    return { status: 'failed', reason: 'ENQUEUE_FAILED' };
  }
  return { status: 'sent' };
}
