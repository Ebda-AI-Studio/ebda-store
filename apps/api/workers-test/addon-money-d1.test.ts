/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Add-on InstaPay money on workerd, the BUILT Worker and the real platform D1 schema (Rule M11; the node twins are the mocked
 * tests/unit/addon-*.test.ts files). The whole money life of one add-on, over HTTP, asserted on the D1 rows:
 *   - the receipt amount: the claim and the receipt's expected amount are the SERVER total (price + the platform VAT, integer piastres,
 *     recomputed by the quote), never the number the payer typed;
 *   - the grant: a super admin's approval settles the claim into ONE succeeded ledger row and ONE term, a replay changes nothing;
 *   - the revoke: reversing an approved payment records one reversal row, ends the term at once, and a replay is a no-op;
 *   - a held payment (the price moved after the receipt): the approval is refused 409 ADDON_PAYMENT_HELD and grants nothing, and
 *     resolving the hold CLOSES the merchant's claim (and its receipt), keeping the transfer reference used only when the money went back.
 * The one-open-claim 409 and the claim amount at the write itself are workers-do/addon-claims-d1.test.ts (they call the service
 * directly, so the guard in account.service is reached; over HTTP the quote answers the same 409 first).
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
      'cf-connecting-ip': `10.9.1.${ip++ & 255}`,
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
    claim: { id: string };
    amountMinor: number;
    vatMinor: number;
    addons: Array<{ sku: string; state: string; enabled: boolean; active: unknown }>;
    held: Array<{ id: string }>;
  };
  error?: { code: string };
}
const json = async (r: Response) => (await r.json()) as Body;

// The three add-ons used. Prices are the approved list (packages/shared/src/addon-prices.ts), in net piastres.
const WIDGET = {
  sku: 'feature:floating_widget',
  planCode: 'addon:feature:floating_widget',
  net: 7_900,
};
const AFFILIATE = { sku: 'feature:affiliate', planCode: 'addon:feature:affiliate', net: 29_900 };
const WAREHOUSE = {
  sku: 'feature:inventory.multi_warehouse',
  planCode: 'addon:feature:inventory.multi_warehouse',
  net: 34_900,
};
// The platform VAT the test switches on: 14 percent, exclusive. Worked by hand, half-up: vat = floor((net * 1400 + 5000) / 10000).
const vatOf = (net: number) => Math.floor((net * 1400 + 5000) / 10000);
const totalOf = (net: number) => net + vatOf(net);

let storeId = '';
let su = '';
let owner = '';
let seq = 0;
const uuid = () => crypto.randomUUID();
const store = (path: string) => `/stores/${storeId}/billing/addons${path}`;

const claimRow = async (id: string) =>
  (await e.PLATFORM_DB.prepare(
    `SELECT status, amount_minor, plan_code, payer_reference, review_note, reviewed_by, billing_event_id
       FROM manual_payment_claims WHERE id = ?1`
  )
    .bind(id)
    .first()) as {
    status: string;
    amount_minor: number;
    plan_code: string;
    payer_reference: string;
    review_note: string | null;
    reviewed_by: string | null;
    billing_event_id: string | null;
  };
const receiptRow = async (claimId: string) =>
  (await e.PLATFORM_DB.prepare(
    `SELECT status, amount_minor, expected_amount_minor, flags, reference_key FROM instapay_receipts WHERE claim_id = ?1`
  )
    .bind(claimId)
    .first()) as {
    status: string;
    amount_minor: number;
    expected_amount_minor: number;
    flags: string;
    reference_key: string | null;
  };
const eventRow = async (id: string) =>
  (await e.PLATFORM_DB.prepare(
    `SELECT status, amount_minor, vat_minor, plan_code, for_period_end, failure_reason FROM billing_events WHERE id = ?1`
  )
    .bind(id)
    .first()) as {
    status: string;
    amount_minor: number;
    vat_minor: number;
    plan_code: string;
    for_period_end: number | null;
    failure_reason: string | null;
  };
const countOf = async (sql: string, ...p: unknown[]) =>
  (
    (await e.PLATFORM_DB.prepare(sql)
      .bind(...p)
      .first()) as { n: number }
  ).n;
const ledger = (planCode: string, where = '1 = 1') =>
  countOf(
    `SELECT COUNT(*) AS n FROM billing_events WHERE store_id = ?1 AND plan_code = ?2 AND ${where}`,
    storeId,
    planCode
  );

/** a draft receipt as upload leaves it (the screenshot bytes live in R2, not under test) */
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
  reference: String(200_000_000_000 + ++seq * 7919),
  transferDate: new Date(Date.now() - 3_600_000).toISOString().slice(0, 10),
  transferTime: '09:00',
  payerName: 'Test Payer',
});
/** the merchant files a receipt for an add-on; `typed` is what the payer wrote on the form */
async function file(item: { sku: string }, typed: number) {
  return call(
    'POST',
    store(`/${item.sku}/instapay/receipts/${await draft()}/submit`),
    owner,
    fields(typed)
  );
}
/** what the merchant's Add-ons page says about one add-on right now */
const shownAs = async (sku: string) => {
  const r = await call('GET', store(''), owner);
  expect(r.status).toBe(200);
  const item = (await json(r)).data.addons.find(a => a.sku === sku);
  expect(item, `${sku} is listed`).toBeTruthy();
  return item as { state: string; enabled: boolean; active: { endsAt: string } | null };
};

describe.skipIf(e.E2E_DB === '1')('add-on InstaPay money on workerd + D1', () => {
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
        .bind(`adn-marker-${i}`, k)
        .run();
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, ?3)'
    )
      .bind(
        'adn-vat',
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
      body: JSON.stringify({ ownerId: 'owner-adn', name: 'Addon Shop', slug: 'addon-shop' }),
    });
    expect(made.status).toBe(200);
    storeId = ((await made.json()) as { id: string }).id;
    await e.PLATFORM_DB.prepare("UPDATE stores SET plan = 'starter' WHERE id = ?1")
      .bind(storeId)
      .run();
    for (const u of ['super-adn', 'owner-adn'])
      await authState(`user:tv:${u}`, [['set', `user:tv:${u}`, '0', {}]]);
    su = await identityAccessToken({ sub: 'super-adn', stores: [], pa: 'super_admin' });
    owner = await accessToken({
      userId: 'owner-adn',
      jti: 'j-adn-o',
      role: 'store_admin',
      storeId,
    });
  });

  it('instructions quote the SERVER total: price + 14 percent VAT, integer piastres', async () => {
    const r = await call('GET', store(`/${WIDGET.sku}/instapay`), owner);
    const body = await json(r);
    expect(r.status, JSON.stringify(body)).toBe(200);
    expect(body.data.amountMinor).toBe(totalOf(WIDGET.net));
    expect(body.data.vatMinor).toBe(vatOf(WIDGET.net));
    expect(totalOf(WIDGET.net)).toBe(9_006); // 7900 + 1106, worked by hand
  });

  it('RECEIPT AMOUNT: a payer who types a false amount still files the server total; the receipt keeps what was typed and is flagged', async () => {
    const r = await file(WIDGET, 100);
    const body = await json(r);
    expect(r.status, JSON.stringify(body)).toBe(201);
    const id = body.data.claim.id as string;
    const c = await claimRow(id);
    expect(c.status).toBe('pending');
    expect(c.plan_code).toBe(WIDGET.planCode);
    expect(c.amount_minor).toBe(9_006); // the server total, not 100
    expect(Number.isInteger(c.amount_minor)).toBe(true);
    const rc = await receiptRow(id);
    expect(rc.amount_minor).toBe(100); // typed, kept as evidence
    expect(rc.expected_amount_minor).toBe(9_006);
    expect(JSON.parse(rc.flags)).toContain('AMOUNT_MISMATCH');
    // nothing is granted by a receipt, and no ledger row exists yet
    expect(await ledger(WIDGET.planCode)).toBe(0);
  });

  it('ONE OPEN CLAIM over HTTP: a second receipt for the same add-on is 409 and no second claim is written', async () => {
    const before = await countOf(
      'SELECT COUNT(*) AS n FROM manual_payment_claims WHERE store_id = ?1 AND plan_code = ?2',
      storeId,
      WIDGET.planCode
    );
    const r = await file(WIDGET, totalOf(WIDGET.net));
    expect(r.status).toBe(409);
    expect((await json(r)).error?.code).toBe('ADDON_AWAITING_CONFIRMATION');
    expect(
      await countOf(
        'SELECT COUNT(*) AS n FROM manual_payment_claims WHERE store_id = ?1 AND plan_code = ?2',
        storeId,
        WIDGET.planCode
      )
    ).toBe(before);
  });

  let widgetEvent = '';
  it('GRANT: the super admin approves; the claim is confirmed, ONE succeeded ledger row for the server total, ONE 30-day term; a replay changes nothing', async () => {
    const claim = (await e.PLATFORM_DB.prepare(
      "SELECT id FROM manual_payment_claims WHERE store_id = ?1 AND plan_code = ?2 AND status = 'pending'"
    )
      .bind(storeId, WIDGET.planCode)
      .first()) as { id: string };
    const t0 = Date.now();
    const r = await call('POST', `/admin/billing/claims/${claim.id}/approve-addon`, su, {
      storeId,
    });
    const body = await json(r);
    expect(r.status, JSON.stringify(body)).toBe(200);
    widgetEvent = body.data.billingEventId;
    const c = await claimRow(claim.id);
    expect(c.status).toBe('confirmed');
    expect(c.billing_event_id).toBe(widgetEvent);
    const ev = await eventRow(widgetEvent);
    expect(ev).toMatchObject({
      status: 'succeeded',
      amount_minor: 9_006,
      vat_minor: 1_106,
      plan_code: WIDGET.planCode,
    });
    expect(ev.for_period_end!).toBeGreaterThanOrEqual(t0 + 30 * DAY);
    expect(ev.for_period_end!).toBeLessThanOrEqual(Date.now() + 30 * DAY);
    expect(await ledger(WIDGET.planCode, "status = 'succeeded'")).toBe(1);
    expect(
      await countOf(
        "SELECT COUNT(*) AS n FROM billing_events WHERE store_id = ?1 AND plan_code LIKE 'addon-grant:%'",
        storeId
      )
    ).toBe(1);
    // replay (a double click): same event, same term, no second row
    const again = await call('POST', `/admin/billing/claims/${claim.id}/approve-addon`, su, {
      storeId,
    });
    expect(again.status, await again.clone().text()).toBe(200);
    expect((await json(again)).data.billingEventId).toBe(widgetEvent);
    expect(await ledger(WIDGET.planCode)).toBe(1);
    expect((await eventRow(widgetEvent)).for_period_end).toBe(ev.for_period_end);
    // the merchant now sees it running
    const shown = await shownAs(WIDGET.sku);
    expect(shown.active).not.toBeNull();
    expect(shown.enabled).toBe(true);
  });

  it('REVOKE: reversing the approved payment records ONE reversal for the full amount and ends the term; a replay is a no-op', async () => {
    const r = await call(
      'POST',
      `/admin/billing/events/${widgetEvent}/reverse-instapay-addon`,
      su,
      {
        reason: 'wrong store',
      }
    );
    const body = await json(r);
    expect(r.status, JSON.stringify(body)).toBe(200);
    expect(body.data.duplicate).toBe(false);
    expect((await eventRow(widgetEvent)).status).toBe('refunded');
    const rev = (await e.PLATFORM_DB.prepare(
      "SELECT amount_minor, status, type FROM billing_events WHERE related_event_id = ?1 AND type = 'refund'"
    )
      .bind(widgetEvent)
      .all()) as { results: Array<{ amount_minor: number; status: string; type: string }> };
    expect(rev.results).toEqual([{ amount_minor: 9_006, status: 'succeeded', type: 'refund' }]);
    const again = await call(
      'POST',
      `/admin/billing/events/${widgetEvent}/reverse-instapay-addon`,
      su,
      {
        reason: 'wrong store',
      }
    );
    expect(again.status).toBe(200);
    expect((await json(again)).data.duplicate).toBe(true);
    expect(
      await countOf(
        "SELECT COUNT(*) AS n FROM billing_events WHERE related_event_id = ?1 AND type = 'refund'",
        widgetEvent
      )
    ).toBe(1);
    // the term is over at once: the merchant's page shows nothing running and the feature is off
    const shown = await shownAs(WIDGET.sku);
    expect(shown.active).toBeNull();
    expect(shown.enabled).toBe(false);
  });

  /** file a receipt, then move the claim amount: the price changed after the receipt, so the approval re-quote disagrees */
  async function heldClaim(item: { sku: string; planCode: string; net: number }) {
    const r = await file(item, totalOf(item.net));
    const body = await json(r);
    expect(r.status, JSON.stringify(body)).toBe(201);
    const id = body.data.claim.id as string;
    await e.PLATFORM_DB.prepare(
      'UPDATE manual_payment_claims SET amount_minor = 1000 WHERE id = ?1'
    )
      .bind(id)
      .run();
    const approve = await call('POST', `/admin/billing/claims/${id}/approve-addon`, su, {
      storeId,
    });
    expect(approve.status).toBe(409);
    expect((await json(approve)).error?.code).toBe('ADDON_PAYMENT_HELD');
    // held means NOT granted: no succeeded row, no term marker, the claim still waits (taken by a reviewer)
    expect(await ledger(item.planCode, "status = 'succeeded'")).toBe(0);
    expect((await claimRow(id)).status).toBe('pending');
    const notOn = await shownAs(item.sku);
    expect(notOn.active).toBeNull();
    expect(notOn.enabled).toBe(false);
    const row = (await e.PLATFORM_DB.prepare(
      'SELECT id, failure_reason FROM billing_events WHERE store_id = ?1 AND plan_code = ?2'
    )
      .bind(storeId, item.planCode)
      .first()) as { id: string; failure_reason: string | null };
    expect(row.failure_reason ?? '').toMatch(/^held/);
    const held = await call('GET', '/admin/billing/held-webhooks', su);
    const entry = (await json(held)).data.held.find(h => JSON.stringify(h).includes(row.id));
    expect(entry, 'the hold is listed for a person').toBeTruthy();
    return { claimId: id, eventId: row.id, holdId: entry.id as string };
  }

  it('HELD RESOLVE not_ours: the claim and its receipt close, and the transfer reference is FREED', async () => {
    const h = await heldClaim(AFFILIATE);
    const before = await claimRow(h.claimId);
    const r = await call('POST', `/admin/billing/held-webhooks/${h.holdId}/resolve`, su, {
      action: 'not_ours',
      note: 'transfer is not ours',
    });
    expect(r.status, await r.clone().text()).toBe(200);
    const c = await claimRow(h.claimId);
    expect(c.status).toBe('rejected');
    expect(c.review_note).toBe('transfer is not ours');
    expect(c.payer_reference).not.toBe(before.payer_reference); // freed for re-filing
    const rc = await receiptRow(h.claimId);
    expect(rc.status).toBe('rejected');
    expect(rc.reference_key).toBeNull();
    expect(await ledger(AFFILIATE.planCode, "status = 'succeeded'")).toBe(0);
    // a retried resolve is refused (already resolved), never applied twice
    const retry = await call('POST', `/admin/billing/held-webhooks/${h.holdId}/resolve`, su, {
      action: 'not_ours',
      note: 'transfer is not ours',
    });
    expect(retry.status).toBe(409);
  });

  it('HELD RESOLVE money returned: the claim and its receipt close, and the transfer reference stays USED', async () => {
    const h = await heldClaim(WAREHOUSE);
    const before = await claimRow(h.claimId);
    const r = await call('POST', `/admin/billing/held-webhooks/${h.holdId}/resolve`, su, {
      action: 'refunded',
      note: 'sent back by hand',
    });
    expect(r.status, await r.clone().text()).toBe(200);
    const c = await claimRow(h.claimId);
    expect(c.status).toBe('rejected');
    expect(c.review_note).toBe('sent back by hand');
    expect(c.payer_reference).toBe(before.payer_reference); // kept: this transfer must not be filed again
    const rc = await receiptRow(h.claimId);
    expect(rc.status).toBe('rejected');
    expect(rc.reference_key).not.toBeNull();
    expect(await ledger(WAREHOUSE.planCode, "status = 'succeeded'")).toBe(0);
  });

  it('HELD RESOLVE credited is refused for an add-on before any write (nothing can hand-credit one)', async () => {
    const extra = { sku: 'feature:bundles', planCode: 'addon:feature:bundles', net: 14_900 };
    const h = await heldClaim(extra);
    const r = await call('POST', `/admin/billing/held-webhooks/${h.holdId}/resolve`, su, {
      action: 'credited',
      note: 'try to credit it',
    });
    expect(r.status).toBe(409);
    expect((await json(r)).error?.code).toBe('HELD_ADDON_CREDIT_UNSUPPORTED');
    expect((await claimRow(h.claimId)).status).toBe('pending');
  });
});
