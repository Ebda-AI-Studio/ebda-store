/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * A provider an admin turned off stays off at EVERY writer of the OFF -> ON transition, on workerd, the BUILT Worker, the real platform D1 schema
 * and a real StoreDO (Rule M11; the in-process twins are tests/unit/self-service-provider-activation.test.ts and assistant-tools-shipping.test.ts).
 *
 *   - a blocked gateway cannot be turned on through the payment settings PUT or the toggle (even for a super admin, who skips the confirm step);
 *   - a blocked carrier cannot be turned on through the carrier PUT (the writer the assistant tool also calls), even for a super admin;
 *   - the block is lifted by an admin decision (unblock), and by nothing the merchant writes (a stray `activated_self` row);
 *   - manual providers (COD, manual delivery) never read the ledger; turning OFF and saving an already-on provider keep working;
 *   - an admin deactivation landing in the middle of a confirm (a D1 trigger fires it at the request write) leaves the provider OFF and the
 *     confirm refused: no `activated_self` row, no `activated` request;
 *   - a second store is unaffected.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { authState, identityAccessToken } from './helpers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

type DoAnswer = { ok: true; json: string } | { ok: false; code: string; message?: string };
const e = env as unknown as {
  E2E_DB: string;
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): { query(storeId: string, q: unknown[]): Promise<DoAnswer> };
  };
};

const MARKER_KEYS = [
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
];
const PROVIDER = 'kashier';
const A = '/provider-activation/store';
const ADMIN = '/admin/provider-activation';

const one = async <T>(sql: string, ...p: unknown[]) =>
  (await e.PLATFORM_DB.prepare(sql)
    .bind(...p)
    .first()) as T;
const ledger = async (storeId: string, op: string, provider = PROVIDER) =>
  (
    await one<{ n: number }>(
      'SELECT COUNT(*) AS n FROM provider_verification_events WHERE source_store_id = ?1 AND provider = ?2 AND op = ?3',
      storeId,
      provider,
      `activation.${op}`
    )
  ).n;
const addLedger = (storeId: string, provider: string, op: string) =>
  e.PLATFORM_DB.prepare(
    "INSERT INTO provider_verification_events (id, provider, source_store_id, op, ok, mode, counted) VALUES (?1, ?2, ?3, ?4, 1, 'sandbox', 0)"
  )
    .bind(`pb-${crypto.randomUUID()}`, provider, storeId, `activation.${op}`)
    .run();
const requestStatuses = async (storeId: string) =>
  (
    await e.PLATFORM_DB.prepare(
      'SELECT status FROM provider_activation_requests WHERE store_id = ?1 AND provider = ?2 ORDER BY created_at'
    )
      .bind(storeId, PROVIDER)
      .all<{ status: string }>()
  ).results.map(r => r.status);
async function enabledInDo(storeId: string, provider = PROVIDER): Promise<boolean> {
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(storeId));
  const a = await stub.query(storeId, [
    { model: 'PaymentConfig', op: 'findMany', args: { where: { provider, storeId } } },
  ]);
  if (!a.ok) throw new Error(`DO refused: ${a.code}`);
  const rows = (JSON.parse(a.json) as Array<Array<{ isEnabled: boolean }>>)[0];
  expect(rows).toHaveLength(1);
  return Boolean(rows[0].isEnabled);
}

describe.skipIf(e.E2E_DB === '1')('provider block at every writer on workerd + D1', () => {
  let m: Merchant;
  let other: Merchant;
  let su = '';
  let seq = 0;
  const preview = (who: Merchant = m) =>
    call(`${A}/${who.storeId}/${PROVIDER}/activate/preview`, {
      method: 'POST',
      token: who.token,
      body: {},
    });
  const confirm = (confirmToken: string, who: Merchant = m, key = `pblock-key-${++seq}`) =>
    call(`${A}/${who.storeId}/${PROVIDER}/activate/confirm`, {
      method: 'POST',
      token: who.token,
      headers: { 'idempotency-key': key },
      body: { confirmToken },
    });
  const saveCredentials = (who: Merchant) =>
    call(`/payment-settings/store/${who.storeId}/${PROVIDER}/credentials`, {
      method: 'PUT',
      token: who.token,
      body: {
        mode: 'sandbox',
        activate: true,
        fields: {
          merchantId: 'MID-1234-567',
          paymentApiKey: 'kashier-api-key',
          secretKey: 'kashier-secret-key',
        },
      },
    });
  const readyToken = async (who: Merchant = m) => {
    const p = await preview(who);
    expect(p.status, p.text).toBe(200);
    expect(p.json.data.outcome, p.text).toBe('ready');
    return p.json.data.confirmToken as string;
  };
  const adminAct = (action: string, who: Merchant = m) =>
    call(`${ADMIN}/${who.storeId}/${PROVIDER}/${action}`, {
      method: 'POST',
      token: su,
      body: { note: 'provider block test, see ledger' },
    });
  const putSettings = (token: string, body: unknown) =>
    call(`/payment-settings/store/${m.storeId}/${PROVIDER}`, { method: 'PUT', token, body });
  const toggle = (token: string, enabled: boolean) =>
    call(`/payment-settings/store/${m.storeId}/${PROVIDER}/toggle`, {
      method: 'POST',
      token,
      body: { enabled },
    });
  const carrierPut = (token: string, carrier: string, body: unknown) =>
    call(`/stores/${m.storeId}/shipping-carriers/configs/${carrier}`, {
      method: 'PUT',
      token,
      body,
    });

  it('fixture: two merchants, a super admin, Kashier credentials saved through the real route, the first turned on then deactivated (BLOCKED)', async () => {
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
    for (const [i, k] of MARKER_KEYS.entries())
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
      )
        .bind(`pblock-marker-${i}`, k)
        .run();
    m = await bootstrapMerchant('pblock', { live: false, look: false });
    other = await bootstrapMerchant('pblock-other', { live: false, look: false });
    await authState(`user:tv:super-pblock`, [['set', 'user:tv:super-pblock', '0', {}]]);
    su = await identityAccessToken({ sub: 'super-pblock', stores: [], pa: 'super_admin' });
    for (const who of [m, other]) {
      const saved = await saveCredentials(who);
      expect(saved.status, saved.text).toBeLessThan(300);
      expect(await enabledInDo(who.storeId)).toBe(false);
    }
    const on = await confirm(await readyToken());
    expect(on.status, on.text).toBe(200);
    expect(await enabledInDo(m.storeId)).toBe(true);
    const off = await adminAct('deactivate');
    expect(off.status, off.text).toBeLessThan(300);
    expect(await enabledInDo(m.storeId)).toBe(false);
    expect(await ledger(m.storeId, 'deactivated')).toBe(1);
  });

  it('BLOCKED gateway: the settings PUT refuses to turn it on, even for a super admin who skips the confirm step', async () => {
    const r = await putSettings(su, { isEnabled: true });
    expect(r.status, r.text).toBe(409);
    expect(r.json.error.code).toBe('PROVIDER_BLOCKED');
    expect(await enabledInDo(m.storeId)).toBe(false);
  });

  it('BLOCKED gateway: the toggle refuses to turn it on, even for a super admin', async () => {
    const r = await toggle(su, true);
    expect(r.status, r.text).toBe(409);
    expect(r.json.error.code).toBe('PROVIDER_BLOCKED');
    expect(await enabledInDo(m.storeId)).toBe(false);
  });

  it('BLOCKED gateway: the merchant still gets the confirm-step refusal, and the self-service flow gets PROVIDER_BLOCKED', async () => {
    const put = await putSettings(m.token, { isEnabled: true });
    expect(put.status, put.text).toBe(409);
    expect(put.json.error.code).toBe('CONFIRMATION_REQUIRED');
    const p = await preview();
    expect(p.status, p.text).toBe(409);
    expect(p.json.error.code).toBe('PROVIDER_BLOCKED');
    expect(await enabledInDo(m.storeId)).toBe(false);
  });

  it('a merchant-written activated_self row never lifts the block (the writer still refuses)', async () => {
    await addLedger(m.storeId, PROVIDER, 'activated_self');
    const r = await toggle(su, true);
    expect(r.status, r.text).toBe(409);
    expect(r.json.error.code).toBe('PROVIDER_BLOCKED');
    expect(await enabledInDo(m.storeId)).toBe(false);
  });

  it('BLOCKED carrier: the carrier PUT (the writer the assistant tool calls) refuses to turn it on, even for a super admin; an unblock row lifts it', async () => {
    await addLedger(m.storeId, 'bosta', 'deactivated');
    const blocked = await carrierPut(su, 'bosta', { enabled: true });
    expect(blocked.status, blocked.text).toBe(409);
    expect(blocked.json.error.code).toBe('PROVIDER_BLOCKED');
    // the merchant gets the confirm-step refusal first
    const mine = await carrierPut(m.token, 'bosta', { enabled: true });
    expect(mine.json.error.code).toBe('CONFIRMATION_REQUIRED');
    // an admin decision lifts it: the writer then reaches the ordinary Test-connection gate (no credentials saved here)
    await addLedger(m.storeId, 'bosta', 'unblocked');
    const lifted = await carrierPut(su, 'bosta', { enabled: true });
    expect(lifted.status, lifted.text).toBe(409);
    expect(lifted.json.error.code).toBe('CONNECTION_NOT_TESTED');
  });

  it('MANUAL providers never read the ledger: COD turns off and on for a store that has a block row for it', async () => {
    await addLedger(m.storeId, 'cod', 'deactivated');
    const cod = (enabled: boolean) =>
      call(`/payment-settings/store/${m.storeId}/cod/toggle`, {
        method: 'POST',
        token: m.token,
        body: { enabled },
      });
    const off = await cod(false);
    expect(off.status, off.text).toBeLessThan(300);
    expect(await enabledInDo(m.storeId, 'cod')).toBe(false);
    const on = await cod(true);
    expect(on.status, on.text).toBeLessThan(300);
    expect(await enabledInDo(m.storeId, 'cod')).toBe(true);
  });

  it('a second store is unaffected: its own test + confirm turns the same provider on while the first stays blocked', async () => {
    const ok = await confirm(await readyToken(other), other);
    expect(ok.status, ok.text).toBe(200);
    expect(await enabledInDo(other.storeId)).toBe(true);
    expect(await enabledInDo(m.storeId)).toBe(false);
    expect(await ledger(other.storeId, 'activated_self')).toBe(1);
  });

  it('an admin UNBLOCK lifts the block: the writers and the self-service flow work again; turning off and re-saving an on provider stay free', async () => {
    const r = await adminAct('unblock');
    expect(r.status, r.text).toBeLessThan(300);
    const token = await readyToken();
    const ok = await confirm(token);
    expect(ok.status, ok.text).toBe(200);
    expect(await enabledInDo(m.storeId)).toBe(true);
    // already on: a settings save that re-sends isEnabled:true is not an enable
    const save = await putSettings(m.token, { isEnabled: true });
    expect(save.status, save.text).toBeLessThan(300);
    const off = await toggle(m.token, false);
    expect(off.status, off.text).toBeLessThan(300);
    expect(await enabledInDo(m.storeId)).toBe(false);
    // a super admin's own toggle on works while unblocked
    const back = await toggle(su, true);
    expect(back.status, back.text).toBeLessThan(300);
    expect(await enabledInDo(m.storeId)).toBe(true);
  });

  it('an admin deactivation landing in the middle of a confirm (at the request write) leaves it OFF and the confirm refused', async () => {
    // reset: off, unblocked
    const off = await adminAct('deactivate');
    expect(off.status, off.text).toBeLessThan(300);
    expect((await adminAct('unblock')).status).toBeLessThan(300);
    const token = await readyToken();
    const before = {
      self: await ledger(m.storeId, 'activated_self'),
      blocks: await ledger(m.storeId, 'deactivated'),
    };
    // the block row lands the moment confirm writes its request row: after the enable, before the confirm's own re-check
    await e.PLATFORM_DB.exec(
      "CREATE TRIGGER pblock_interleave BEFORE INSERT ON provider_activation_requests WHEN NEW.provider = 'kashier' BEGIN INSERT INTO provider_verification_events (id, provider, source_store_id, op, ok, mode, counted) VALUES ('pblock-trigger-row', 'kashier', NEW.store_id, 'activation.deactivated', 1, 'sandbox', 0); END"
    );
    let r;
    try {
      r = await confirm(token);
    } finally {
      await e.PLATFORM_DB.exec('DROP TRIGGER IF EXISTS pblock_interleave');
    }
    // the open request from the earlier flow may be reused (UPDATE, no trigger): then the block is written by hand at the same point
    if (r.status === 200) {
      // fall back to the update path: nothing interleaved, so this run proves nothing; fail loudly rather than pass
      throw new Error(`interleave did not fire (request reused): ${r.text}`);
    }
    expect(r.status, r.text).toBe(409);
    expect(r.json.error.code).toBe('PROVIDER_BLOCKED');
    expect(await enabledInDo(m.storeId)).toBe(false);
    expect(await ledger(m.storeId, 'activated_self')).toBe(before.self);
    expect(await ledger(m.storeId, 'deactivated')).toBe(before.blocks + 1);
    expect((await requestStatuses(m.storeId)).at(-1)).not.toBe('activated');
  });
});
