/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * F2 (D2 port batches): the add-on review, reversal and AI-pack rules that were only proven by node-vitest tests with mocked
 * repos, now on workerd, the BUILT Worker and the real platform D1 schema (Rule M11). Node twins: tests/unit/addon-claim-reject-guard,
 * addon-claim-plan-path-guard, self-service-billing-addons-settle (P5 crash retry, F1 re-place), self-service-billing-addons (A9/B5).
 *   - reject vs approve race: concurrent approve + reject of one claim end consistent (confirmed WITH one ledger row, or rejected with NONE);
 *     a claim an approval already took is never rejected (409 APPROVAL_IN_PROGRESS);
 *   - the plan path ("record manual payment") refuses an add-on claim (409 USE_ADDON_APPROVAL) and writes nothing;
 *   - crash retry of a reversal: a pending refund row, or a succeeded refund row with the charge not yet flipped, is finished by the retry, once;
 *   - F1: reversing a term re-places the term queued behind it so it starts now;
 *   - AI packs: a pack raises the store daily cap after approval, a second pack bought while one runs adds nothing until it starts.
 * Same fixture as addon-money-d1.test.ts (a DO store on a lower plan, Ebda VAT on, a super admin).
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { accessToken, authState, identityAccessToken } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  E2E_DB: string;
};
const BASE = 'https://api.ebda.app/api/v1';
const DAY = 86_400_000;
let ip = 0;
const call = (method: string, path: string, token: string, body?: unknown) =>
  e.API.fetch(BASE + path, {
    method,
    headers: {
      'cf-connecting-ip': `10.9.2.${ip++ & 255}`,
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
interface Body {
  success: boolean;
  data: {
    billingEventId: string;
    duplicate: boolean;
    refundEventId: string;
    claim: { id: string };
    addons: Array<{
      sku: string;
      state: string;
      enabled: boolean;
      active: { endsAt: string } | null;
    }>;
    ai: { baseCap: number; extra: number; cap: number };
  };
  error?: { code: string };
}
const json = async (r: Response) => (await r.json()) as Body;

const item = (sku: string, net: number) => ({ sku, planCode: `addon:${sku}`, net });
const RACE = item('feature:payment_abandonment', 14_900); // race rounds
const PLAN_PATH = item('feature:inventory.purchase_orders', 24_900); // plan-path guard, reject under approval
const PENDING_RETRY = item('feature:inventory.bulk_adjustments', 12_900); // crash retry: pending refund row
const FLIP_RETRY = item('feature:accounting.multi_currency', 14_900); // crash retry: succeeded refund row, charge not flipped
const BARCODE = item('feature:inventory.barcode', 19_900); // F1 queue re-place
const PACK = item('ai:topup_300', 4_900);
const vatOf = (net: number) => Math.floor((net * 1400 + 5000) / 10000);
const totalOf = (net: number) => net + vatOf(net);

let storeId = '';
let su = '';
let owner = '';
const uuid = () => crypto.randomUUID();
const store = (path: string) => `/stores/${storeId}/billing/addons${path}`;
let seq = 0;

const one = async <T>(sql: string, ...p: unknown[]) =>
  (await e.PLATFORM_DB.prepare(sql)
    .bind(...p)
    .first()) as T;
const countOf = async (sql: string, ...p: unknown[]) => (await one<{ n: number }>(sql, ...p)).n;
const claimRow = (id: string) =>
  one<{ status: string; reviewed_by: string | null; billing_event_id: string | null }>(
    'SELECT status, reviewed_by, billing_event_id FROM manual_payment_claims WHERE id = ?1',
    id
  );
const eventRow = (id: string) =>
  one<{ status: string; for_period_end: number | null }>(
    'SELECT status, for_period_end FROM billing_events WHERE id = ?1',
    id
  );
const succeededRows = (planCode: string) =>
  countOf(
    "SELECT COUNT(*) AS n FROM billing_events WHERE store_id = ?1 AND plan_code = ?2 AND type = 'upgrade' AND status = 'succeeded'",
    storeId,
    planCode
  );

async function draft() {
  const id = uuid();
  await e.PLATFORM_DB.prepare(
    `INSERT INTO instapay_receipts (id, store_id, kind, storage_key, mime_type, size_bytes, sha256)
     VALUES (?1, ?2, 'subscription', ?3, 'image/png', 10, ?4)`
  )
    .bind(id, storeId, `stores/${storeId}/instapay-receipts/${id}.png`, `sha-${id}`)
    .run();
  return id;
}
const fields = (amountMinor: number) => ({
  amountMinor,
  reference: String(300_000_000_000 + ++seq * 7919),
  transferDate: new Date(Date.now() - 3_600_000).toISOString().slice(0, 10),
  transferTime: '09:00',
  payerName: 'Test Payer',
});
/** the merchant files a receipt for an add-on at the server total; returns the claim id */
async function fileClaim(it: { sku: string; net: number }) {
  const r = await call(
    'POST',
    store(`/${it.sku}/instapay/receipts/${await draft()}/submit`),
    owner,
    fields(totalOf(it.net))
  );
  const body = await json(r);
  expect(r.status, `${it.sku} file: ${JSON.stringify(body)}`).toBe(201);
  return body.data.claim.id;
}
const approve = (claimId: string) =>
  call('POST', `/admin/billing/claims/${claimId}/approve-addon`, su, { storeId });
const reject = (claimId: string) =>
  call('POST', `/admin/billing/claims/${claimId}/reject`, su, { storeId, note: 'not received' });
/** file + approve: returns the succeeded ledger event id */
async function buy(it: { sku: string; net: number }) {
  const claimId = await fileClaim(it);
  const r = await approve(claimId);
  const body = await json(r);
  expect(r.status, `${it.sku} approve: ${JSON.stringify(body)}`).toBe(200);
  return body.data.billingEventId;
}
const reverse = (eventId: string) =>
  call('POST', `/admin/billing/events/${eventId}/reverse-instapay-addon`, su, {
    reason: 'wrong store',
  });
const shownAs = async (sku: string) => {
  const r = await call('GET', store(''), owner);
  expect(r.status).toBe(200);
  const b = await json(r);
  return { item: b.data.addons.find(a => a.sku === sku), ai: b.data.ai };
};

describe.skipIf(e.E2E_DB === '1')('add-on review, reversal and AI packs on workerd + D1', () => {
  it('fixture: a DO store on a lower plan, Ebda VAT on, a store owner and a super admin', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const p of DEFAULT_PLAN_SEEDS)
      await e.PLATFORM_DB.prepare(
        'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)'
      )
        .bind(
          `plan-${p.code}`,
          p.code,
          p.nameEn,
          p.nameAr,
          p.featureTier,
          JSON.stringify(p.limits),
          p.priceMonthlyMinor,
          p.priceYearlyMinor
        )
        .run();
    for (const [i, k] of [
      'platform_cutover.billing',
      'platform_cutover.access',
      'platform_cutover.platform',
      'platform_cutover.inbox',
      'platform_cutover.ai-usage',
      'platform_cutover.analytics',
      'platform_cutover.payments',
      'platform_cutover.ops',
      'platform_cutover.audit',
      'customer_auth_cutover.__all',
    ].entries())
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
      )
        .bind(`adr-marker-${i}`, k)
        .run();
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, ?3)'
    )
      .bind(
        'adr-vat',
        'ebda.vat',
        JSON.stringify({
          enabled: true,
          rate: 14,
          mode: 'exclusive',
          trn: '123456789',
          legalName: 'Ebda Test Co',
        })
      )
      .run();
    const made = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({ ownerId: 'owner-adr', name: 'Review Shop', slug: 'review-shop' }),
    });
    expect(made.status).toBe(200);
    storeId = ((await made.json()) as { id: string }).id;
    await e.PLATFORM_DB.prepare("UPDATE stores SET plan = 'starter' WHERE id = ?1")
      .bind(storeId)
      .run();
    for (const u of ['super-adr', 'owner-adr'])
      await authState(`user:tv:${u}`, [['set', `user:tv:${u}`, '0', {}]]);
    su = await identityAccessToken({ sub: 'super-adr', stores: [], pa: 'super_admin' });
    owner = await accessToken({
      userId: 'owner-adr',
      jti: 'j-adr-o',
      role: 'store_admin',
      storeId,
    });
  });

  it('RACE: approve and reject fired together on one claim end consistent, three rounds (confirmed WITH a ledger row, or rejected with NONE)', async () => {
    let confirmed = 0;
    for (let round = 0; round < 3; round++) {
      const claimId = await fileClaim(RACE);
      const [a, r] = await Promise.all([approve(claimId), reject(claimId)]);
      const c = await claimRow(claimId);
      expect(['confirmed', 'rejected'], `round ${round}: ${a.status}/${r.status}`).toContain(
        c.status
      );
      if (c.status === 'confirmed') {
        confirmed++;
        expect(a.status).toBe(200);
        expect(r.status).toBe(409); // the reject lost: it never acts under an approval
        expect(c.billing_event_id).not.toBeNull();
        expect((await eventRow(c.billing_event_id!)).status).toBe('succeeded');
      } else {
        expect(r.status).toBe(200);
        expect(a.status).toBe(409); // the approval was refused: nothing granted
        expect(c.billing_event_id).toBeNull();
      }
      // never both: the succeeded ledger rows are exactly the confirmed claims so far
      expect(await succeededRows(RACE.planCode)).toBe(confirmed);
    }
  });

  let pushClaim = '';
  it('REJECT UNDER APPROVAL: a claim an approval already took (reviewed_by set, still pending) is NOT rejected: 409 APPROVAL_IN_PROGRESS', async () => {
    pushClaim = await fileClaim(PLAN_PATH);
    await e.PLATFORM_DB.prepare(
      "UPDATE manual_payment_claims SET reviewed_by = 'admin-1' WHERE id = ?1"
    )
      .bind(pushClaim)
      .run();
    const r = await reject(pushClaim);
    expect(r.status).toBe(409);
    expect((await json(r)).error?.code).toBe('APPROVAL_IN_PROGRESS');
    const c = await claimRow(pushClaim);
    expect(c.status).toBe('pending');
    expect(c.reviewed_by).toBe('admin-1');
  });

  it('PLAN PATH GUARD: "record manual payment" on an add-on claim is refused 409 USE_ADDON_APPROVAL and writes nothing', async () => {
    const eventsBefore = await countOf(
      'SELECT COUNT(*) AS n FROM billing_events WHERE store_id = ?1',
      storeId
    );
    const subBefore = await one<{ plan_code: string | null; status: string | null }>(
      'SELECT plan_code, status FROM store_subscriptions WHERE store_id = ?1',
      storeId
    );
    const r = await call('POST', `/admin/stores/${storeId}/manual-payment`, su, {
      planCode: 'growth',
      interval: 'monthly',
      amountMinor: totalOf(PLAN_PATH.net),
      method: 'instapay',
      reference: '412345678901',
      paidAt: new Date().toISOString(),
      claimId: pushClaim,
    });
    expect(r.status).toBe(409);
    expect((await json(r)).error?.code).toBe('USE_ADDON_APPROVAL');
    expect(
      await countOf('SELECT COUNT(*) AS n FROM billing_events WHERE store_id = ?1', storeId)
    ).toBe(eventsBefore);
    expect(
      (await one(
        'SELECT plan_code, status FROM store_subscriptions WHERE store_id = ?1',
        storeId
      )) ?? null
    ).toEqual(subBefore ?? null);
    expect((await claimRow(pushClaim)).status).toBe('pending');
  });

  it('CRASH RETRY (pending refund row): a reversal that died after its refund row is finished by the retry, once, never a bare duplicate', async () => {
    const ev = await buy(PENDING_RETRY);
    // the crash: the refund row exists (pending) but the settlement never ran
    await e.PLATFORM_DB.prepare(
      `INSERT INTO billing_events (id, store_id, type, plan_code, amount_minor, provider, idempotency_key, related_event_id, status)
       VALUES (?1, ?2, 'refund', ?3, ?4, 'instapay', ?5, ?6, 'pending')`
    )
      .bind(
        uuid(),
        storeId,
        PENDING_RETRY.planCode,
        totalOf(PENDING_RETRY.net),
        `addon-reverse:${ev}`,
        ev
      )
      .run();
    expect((await eventRow(ev)).status).toBe('succeeded');
    const r = await reverse(ev);
    const body = await json(r);
    expect(r.status, JSON.stringify(body)).toBe(200);
    expect(body.data.duplicate).toBe(false); // the work was finished, not reported as already done
    expect((await eventRow(ev)).status).toBe('refunded');
    expect(
      await countOf(
        "SELECT COUNT(*) AS n FROM billing_events WHERE related_event_id = ?1 AND type = 'refund' AND status = 'succeeded'",
        ev
      )
    ).toBe(1);
    expect((await shownAs(PENDING_RETRY.sku)).item!.active).toBeNull();
  });

  it('CRASH RETRY (refund succeeded, charge not flipped): the retry flips the charge and ends the term, once', async () => {
    const ev = await buy(FLIP_RETRY);
    await e.PLATFORM_DB.prepare(
      `INSERT INTO billing_events (id, store_id, type, plan_code, amount_minor, provider, idempotency_key, related_event_id, status)
       VALUES (?1, ?2, 'refund', ?3, ?4, 'instapay', ?5, ?6, 'succeeded')`
    )
      .bind(
        uuid(),
        storeId,
        FLIP_RETRY.planCode,
        totalOf(FLIP_RETRY.net),
        `addon-reverse:${ev}`,
        ev
      )
      .run();
    expect((await eventRow(ev)).status).toBe('succeeded'); // the charge still reads paid
    const r = await reverse(ev);
    expect(r.status).toBe(200);
    expect((await json(r)).data.duplicate).toBe(false);
    expect((await eventRow(ev)).status).toBe('refunded');
    expect(
      await countOf(
        "SELECT COUNT(*) AS n FROM billing_events WHERE related_event_id = ?1 AND type = 'refund'",
        ev
      )
    ).toBe(1);
    // a fully reversed purchase stays a no-op duplicate
    const again = await reverse(ev);
    expect(again.status).toBe(200);
    expect((await json(again)).data.duplicate).toBe(true);
    expect((await shownAs(FLIP_RETRY.sku)).item!.active).toBeNull();
  });

  it('F1: reversing the FIRST of two chained terms re-places the queued one: it starts now and runs its full 30 days', async () => {
    const a = await buy(BARCODE);
    const b = await buy(BARCODE); // bought while A runs: queued behind it
    const aEnd = (await eventRow(a)).for_period_end!;
    const bEndQueued = (await eventRow(b)).for_period_end!;
    expect(bEndQueued - aEnd).toBeGreaterThanOrEqual(29 * DAY); // chained: B runs after A
    const t0 = Date.now();
    const r = await reverse(a);
    expect(r.status, await r.clone().text()).toBe(200);
    const bEndNow = (await eventRow(b)).for_period_end!;
    // B now starts now: its end is about 30 days from now, not from A's old end
    expect(bEndNow).toBeGreaterThanOrEqual(t0 + 30 * DAY - 1_000);
    expect(bEndNow).toBeLessThanOrEqual(Date.now() + 30 * DAY + 1_000);
    expect(bEndNow).toBeLessThan(bEndQueued);
    const shown = (await shownAs(BARCODE.sku)).item!;
    expect(shown.active).not.toBeNull(); // the merchant keeps B
    expect(Date.parse(shown.active!.endsAt)).toBe(bEndNow);
  });

  it('AI PACK: an approved +300 pack raises the store daily cap by 300; a second pack bought while it runs adds nothing until it starts', async () => {
    const before = (await shownAs(PACK.sku)).ai;
    expect(before.extra).toBe(0);
    const first = await buy(PACK);
    const afterOne = (await shownAs(PACK.sku)).ai;
    expect(afterOne.extra).toBe(300);
    expect(afterOne.cap).toBeGreaterThanOrEqual(before.cap);
    const second = await buy(PACK); // queued behind the first
    const queuedEnd = (await eventRow(second)).for_period_end!;
    const firstEnd = (await eventRow(first)).for_period_end!;
    expect(queuedEnd - firstEnd).toBeGreaterThanOrEqual(29 * DAY);
    const afterTwo = (await shownAs(PACK.sku)).ai;
    expect(afterTwo.extra).toBe(300); // still 300, not 600: the second has not started (B5)
    // reversing the first ends it and starts the second now: the extra is still exactly one pack
    const r = await reverse(first);
    expect(r.status, await r.clone().text()).toBe(200);
    expect((await shownAs(PACK.sku)).ai.extra).toBe(300);
    // reversing the second too leaves no pack running
    expect((await reverse(second)).status).toBe(200);
    expect((await shownAs(PACK.sku)).ai.extra).toBe(0);
  });
});
