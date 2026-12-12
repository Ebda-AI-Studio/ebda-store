/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * SELF-SERVICE PROVIDER ACTIVATION (A7) on workerd, the BUILT Worker, the real platform D1 schema and a real StoreDO (Rule M11; the
 * Postgres twin is tests/integration/provider-activation.test.ts). Postgres is absent. The only stub is the network edge: the
 * `gateway-stub` outbound service answers Kashier's Test connection call (vitest.workers.config.mts).
 *
 * Over HTTP, asserted on the D1 rows and the StoreDO's payment config:
 *   - Test and turn on: the SERVER runs the test with the stored credentials; a failing test returns no token and enables nothing;
 *   - a pass returns a single-use confirm token; with it + an Idempotency-Key the provider is enabled in the StoreDO, ONE
 *     `activation.activated_self` ledger row and ONE `activated` request row are written; the same key replays the first answer;
 *     the token is single-use; a concurrent double confirm enables once and writes one ledger row;
 *   - the activation ledger is append-only on D1: an UPDATE or DELETE of an `activation.*` row is refused by the trigger
 *     (other ops stay editable);
 *   - the super-admin OVERRIDE deactivate: switches the provider off, appends `activation.deactivated`, closes the request with the
 *     note; the store is then BLOCKED (preview refuses 409 PROVIDER_BLOCKED, the owner cannot re-enable it);
 *   - unblock lifts the block with an `activation.unblocked` row.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { createHmac, hkdfSync, randomUUID } from 'node:crypto';
import { authState, identityAccessToken } from './helpers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

type DoAnswer = { ok: true; json: string } | { ok: false; code: string; message?: string };
const e = env as unknown as {
  E2E_DB: string;
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  ENCRYPTION_KEY: string;
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): { query(storeId: string, q: unknown[]): Promise<DoAnswer> };
  };
};

/**
 * A second REAL confirm token for the SAME confirmation, minted exactly as `signConfirmToken` does (HKDF key from the Worker's
 * ENCRYPTION_KEY under the label `ebda:mcp-confirm-mac:v1`, HMAC-SHA256 over the base64url payload, a fresh jti and expiry).
 * Importing the Worker's own module into the test isolate overflows the stack, so the recipe is repeated here.
 */
function mintConfirmToken(subject: Record<string, string>): string {
  const key = Buffer.from(
    hkdfSync('sha256', e.ENCRYPTION_KEY, 'ebda:derived-secret', 'ebda:mcp-confirm-mac:v1', 32)
  );
  const body = Buffer.from(
    JSON.stringify({ ...subject, exp: Date.now() + 120_000, jti: randomUUID() }),
    'utf8'
  ).toString('base64url');
  return `${body}.${createHmac('sha256', key).update(body).digest('hex')}`;
}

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
const ledger = async (storeId: string, op: string) =>
  (
    await one<{ n: number }>(
      'SELECT COUNT(*) AS n FROM provider_verification_events WHERE source_store_id = ?1 AND provider = ?2 AND op = ?3',
      storeId,
      PROVIDER,
      `activation.${op}`
    )
  ).n;
const requestStatuses = async (storeId: string) =>
  (
    await e.PLATFORM_DB.prepare(
      'SELECT status FROM provider_activation_requests WHERE store_id = ?1 AND provider = ?2 ORDER BY created_at'
    )
      .bind(storeId, PROVIDER)
      .all<{ status: string }>()
  ).results.map(r => r.status);
async function isEnabled(storeId: string): Promise<boolean> {
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(storeId));
  const a = await stub.query(storeId, [
    { model: 'PaymentConfig', op: 'findMany', args: { where: { provider: PROVIDER, storeId } } },
  ]);
  if (!a.ok) throw new Error(`DO refused: ${a.code}`);
  const rows = (JSON.parse(a.json) as Array<Array<{ isEnabled: boolean }>>)[0];
  expect(rows).toHaveLength(1);
  return Boolean(rows[0].isEnabled);
}

describe.skipIf(e.E2E_DB === '1')('provider activation on workerd + D1', () => {
  let m: Merchant;
  let su = '';
  let seq = 0;
  const preview = (token = m.token) =>
    call(`${A}/${m.storeId}/${PROVIDER}/activate/preview`, { method: 'POST', token, body: {} });
  const confirm = (confirmToken: string, key = `pact-key-${++seq}`) =>
    call(`${A}/${m.storeId}/${PROVIDER}/activate/confirm`, {
      method: 'POST',
      token: m.token,
      headers: { 'idempotency-key': key },
      body: { confirmToken },
    });
  // the real credentials route: write-only fields for one mode, sandbox made the active one; it runs the sandbox-first check itself
  const saveCredentials = (secretKey: string) =>
    call(`/payment-settings/store/${m.storeId}/${PROVIDER}/credentials`, {
      method: 'PUT',
      token: m.token,
      body: {
        mode: 'sandbox',
        activate: true,
        fields: { merchantId: 'MID-1234-567', paymentApiKey: 'kashier-api-key', secretKey },
      },
    });
  const readyToken = async () => {
    const p = await preview();
    expect(p.status, p.text).toBe(200);
    expect(p.json.data.outcome, p.text).toBe('ready');
    return p.json.data.confirmToken as string;
  };

  it('fixture: a merchant with a store, a super admin, Kashier credentials saved through the real settings route', async () => {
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
        .bind(`pact-marker-${i}`, k)
        .run();
    m = await bootstrapMerchant('pact', { live: false, look: false });
    await authState(`user:tv:super-pact`, [['set', 'user:tv:super-pact', '0', {}]]);
    su = await identityAccessToken({ sub: 'super-pact', stores: [], pa: 'super_admin' });
    const saved = await saveCredentials('kashier-secret-key');
    expect(saved.status, saved.text).toBeLessThan(300);
    expect(await isEnabled(m.storeId)).toBe(false);
  });

  it('a failing test returns no token and enables nothing', async () => {
    // the stored Secret key decides the stubbed Kashier answer: a key starting "reject" is refused
    const put = await saveCredentials('reject-this-key');
    expect(put.status, put.text).toBeLessThan(300);
    const p = await preview();
    expect(p.status, p.text).toBe(200);
    expect(p.json.data.outcome).toBe('failed');
    expect(p.json.data.confirmToken).toBeUndefined();
    expect(await isEnabled(m.storeId)).toBe(false);
    expect(await ledger(m.storeId, 'activated_self')).toBe(0);
    // put the good key back for the rest of the file
    const fix = await saveCredentials('kashier-secret-key');
    expect(fix.status, fix.text).toBeLessThan(300);
  });

  it('a passing test + the confirm token enables the provider: ONE ledger row, ONE activated request, enabled in the StoreDO', async () => {
    const token = await readyToken();
    const key = `pact-key-${++seq}`;
    const r = await confirm(token, key);
    expect(r.status, r.text).toBe(200);
    expect(r.json.data).toMatchObject({ activated: true, provider: PROVIDER, replayed: false });
    expect(await isEnabled(m.storeId)).toBe(true);
    expect(await ledger(m.storeId, 'activated_self')).toBe(1);
    expect(await requestStatuses(m.storeId)).toEqual(['activated']);
    // the claim row records WHO claimed it: the jti of this very token (identity-keyed healing reads it)
    const claim = await one<{ claim_token: string | null }>(
      `SELECT claim_token FROM provider_activation_requests WHERE store_id = '${m.storeId}' AND status = 'activated'`
    );
    expect(claim.claim_token).toBe(jtiOf(token));
    // the same Idempotency-Key replays the first answer and writes nothing again
    const again = await confirm(token, key);
    expect(again.status, again.text).toBe(200);
    expect(again.json.data.replayed).toBe(true);
    expect(await ledger(m.storeId, 'activated_self')).toBe(1);
    expect(await requestStatuses(m.storeId)).toEqual(['activated']);
  });

  it('APPEND-ONLY: an UPDATE or a DELETE of an activation ledger row is refused by the D1 trigger; other ops stay editable', async () => {
    const row = await one<{ id: string }>(
      "SELECT id FROM provider_verification_events WHERE source_store_id = ?1 AND op = 'activation.activated_self'",
      m.storeId
    );
    await expect(
      e.PLATFORM_DB.prepare("UPDATE provider_verification_events SET mode = 'live' WHERE id = ?1")
        .bind(row.id)
        .run()
    ).rejects.toThrow(/append-only/);
    await expect(
      e.PLATFORM_DB.prepare('DELETE FROM provider_verification_events WHERE id = ?1')
        .bind(row.id)
        .run()
    ).rejects.toThrow(/append-only/);
    expect(await ledger(m.storeId, 'activated_self')).toBe(1);
    // real-use evidence rows keep their old behaviour
    await e.PLATFORM_DB.prepare(
      "INSERT INTO provider_verification_events (id, provider, source_store_id, op, ok) VALUES ('pact-ev-1', ?1, ?2, 'charge', 1)"
    )
      .bind(PROVIDER, m.storeId)
      .run();
    await e.PLATFORM_DB.prepare(
      "UPDATE provider_verification_events SET ok = 0 WHERE id = 'pact-ev-1'"
    ).run();
    await e.PLATFORM_DB.prepare(
      "DELETE FROM provider_verification_events WHERE id = 'pact-ev-1'"
    ).run();
  });

  it('DEACTIVATE (super-admin override): switches it off, appends the ledger row, closes the request, and the store is BLOCKED', async () => {
    const r = await call(`${ADMIN}/${m.storeId}/${PROVIDER}/deactivate`, {
      method: 'POST',
      token: su,
      body: { note: 'chargebacks on this store, contact support' },
    });
    expect(r.status, r.text).toBeLessThan(300);
    expect(await isEnabled(m.storeId)).toBe(false);
    expect(await ledger(m.storeId, 'deactivated')).toBe(1);
    expect(await requestStatuses(m.storeId)).toEqual(['rejected']);
    // blocked: the owner cannot start a new activation
    const p = await preview();
    expect(p.status, p.text).toBe(409);
    expect(p.json.error.code).toBe('PROVIDER_BLOCKED');
    // and the ledger is untouched by the refusal
    expect(await ledger(m.storeId, 'activated_self')).toBe(1);
  });

  it('a deactivate of a provider that is not on is 409 NOT_ACTIVE and writes no ledger row', async () => {
    const r = await call(`${ADMIN}/${m.storeId}/${PROVIDER}/deactivate`, {
      method: 'POST',
      token: su,
      body: { note: 'second time, nothing to turn off' },
    });
    expect(r.status, r.text).toBe(409);
    expect(r.json.error.code).toBe('NOT_ACTIVE');
    expect(await ledger(m.storeId, 'deactivated')).toBe(1);
  });

  it('UNBLOCK lifts the block with an unblocked ledger row, and a fresh test + confirm can enable it again', async () => {
    const r = await call(`${ADMIN}/${m.storeId}/${PROVIDER}/unblock`, {
      method: 'POST',
      token: su,
      body: { note: 'resolved with the owner' },
    });
    expect(r.status, r.text).toBeLessThan(300);
    expect(await ledger(m.storeId, 'unblocked')).toBe(1);
    const token = await readyToken();
    const ok = await confirm(token);
    expect(ok.status, ok.text).toBe(200);
    expect(await isEnabled(m.storeId)).toBe(true);
    expect(await ledger(m.storeId, 'activated_self')).toBe(2);
  });

  // WHAT THIS USED TO PIN: the loser of a concurrent double confirm answered 409, and a later replay of the same token was refused
  // as used. That moved with PROVIDERS-ACTIVATION-3's amendment (2026-12-12): the same token IS the same claimant, so its retry
  // finishes the activation idempotently instead of being refused - which is also what lets a merchant re-enable a provider that an
  // edited key or a mode switch turned off. What still holds, and is asserted here, is the part that protects money: ONE ledger
  // row, one enable, one request row, whatever the number of confirms.
  it('a concurrent double confirm and a later replay enable once and write ONE ledger row, whatever the number of confirms', async () => {
    const off = await call(`${ADMIN}/${m.storeId}/${PROVIDER}/deactivate`, {
      method: 'POST',
      token: su,
      body: { note: 'reset for the race' },
    });
    expect(off.status, off.text).toBeLessThan(300);
    await call(`${ADMIN}/${m.storeId}/${PROVIDER}/unblock`, {
      method: 'POST',
      token: su,
      body: { note: 'reset for the race' },
    });
    const before = await ledger(m.storeId, 'activated_self');
    const token = await readyToken();
    const [x, y] = await Promise.all([confirm(token), confirm(token)]);
    const codes = [x.status, y.status].sort();
    expect(codes[0], `${x.text} | ${y.text}`).toBe(200);
    expect(codes[1], `${x.text} | ${y.text}`).toBe(200);
    expect(await ledger(m.storeId, 'activated_self')).toBe(before + 1);
    expect(await isEnabled(m.storeId)).toBe(true);
    // the same token again: the same claimant retrying, so it finishes the same activation and appends nothing
    const reuse = await confirm(token);
    expect(reuse.status, reuse.text).toBe(200);
    expect(await ledger(m.storeId, 'activated_self')).toBe(before + 1);
  });

  // THE CLAIM (#786): the database decides, whichever token confirms. The cases below put the store in the exact state a race leaves
  // behind, so the claim itself is under test whatever the token and idempotency layers in front of it do.
  const reset = async () => {
    // the preview budget (10 per 10 min per store + provider) lives in AuthState and outlives a test run: open it for each case
    const budget = `rl:provider-activation-preview:${m.storeId}:${PROVIDER}`;
    await authState(budget, [['del', budget]]);
    const off = await call(`${ADMIN}/${m.storeId}/${PROVIDER}/deactivate`, {
      method: 'POST',
      token: su,
      body: { note: 'reset for the claim cases' },
    });
    expect([200, 409]).toContain(off.status); // 409 NOT_ACTIVE when nothing is on
    await call(`${ADMIN}/${m.storeId}/${PROVIDER}/unblock`, {
      method: 'POST',
      token: su,
      body: {},
    });
    expect(await isEnabled(m.storeId)).toBe(false);
  };
  // `ageMs`: how long ago the claim was made (a crash leaves an OLD claim; a winner still mid-flight leaves a fresh one)
  // `claimToken`: the jti of the confirm token that made the claim (null = another confirm, unknown to the retry)
  const seedActivated = (id: string, ageMs = 0, claimToken: string | null = null) =>
    e.PLATFORM_DB.prepare(
      "INSERT INTO provider_activation_requests (id, store_id, provider, status, decided_by_id, decided_at, claim_token) VALUES (?1, ?2, ?3, 'activated', 'racer', ?4, ?5)"
    )
      .bind(id, m.storeId, PROVIDER, Date.now() - ageMs, claimToken)
      .run();
  const jtiOf = (token: string) =>
    (JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) as { jti: string })
      .jti;
  const activatedRows = async () =>
    (
      await e.PLATFORM_DB.prepare(
        "SELECT id FROM provider_activation_requests WHERE store_id = ?1 AND provider = ?2 AND status = 'activated'"
      )
        .bind(m.storeId, PROVIDER)
        .all<{ id: string }>()
    ).results.map(r => r.id);

  // WHAT THIS USED TO PIN: 409 ALREADY_ACTIVE. It moved with PROVIDERS-ACTIVATION-3's amendment (2026-12-12): a recorded
  // activation is not final, because the same shape is what a merchant sees after editing a key or switching a mode disables
  // the provider - and main ships that re-enable. The row is reused, the enable is idempotent, and the ledger's unique key
  // still writes exactly one row, which is the guarantee that matters here.
  it('CLAIM LOSER: another confirm already won the claim and recorded it, so this one reuses the row, enables idempotently and appends no second ledger row', async () => {
    await reset();
    const token = await readyToken(); // valid, taken before the other confirm won
    await seedActivated('pact-won-req');
    await e.PLATFORM_DB.prepare(
      "INSERT INTO provider_verification_events (id, provider, source_store_id, op, ok, mode, ref) VALUES ('pact-won-ledger', ?1, ?2, 'activation.activated_self', 1, 'sandbox', 'pact-won-req')"
    )
      .bind(PROVIDER, m.storeId)
      .run();
    const before = await ledger(m.storeId, 'activated_self');
    const r = await confirm(token);
    expect(r.status, r.text).toBe(200);
    expect(await isEnabled(m.storeId)).toBe(true);
    // the winner's row already exists and the unique key makes this append a no-op: still exactly one row
    expect(await ledger(m.storeId, 'activated_self')).toBe(before);
    expect(await activatedRows()).toEqual(['pact-won-req']);
  });

  it('TWO DIFFERENT VALID TOKENS confirmed at the same moment: one activation, one ledger row, the other is 409 ALREADY_ACTIVE', async () => {
    await reset();
    const tokenA = await readyToken();
    // A second REAL token for the same confirmation (same store, provider, actor and test run), with its own jti and expiry, minted
    // with the Worker's own signing key: both verify and both can be consumed, so only the database claim can tell them apart.
    const p = JSON.parse(Buffer.from(tokenA.split('.')[0], 'base64url').toString('utf8')) as {
      tool: string;
      storeId: string;
      keyId: string;
      userId: string;
      argsHash: string;
    };
    const tokenB = mintConfirmToken({
      tool: p.tool,
      storeId: p.storeId,
      keyId: p.keyId,
      userId: p.userId,
      argsHash: p.argsHash,
    });
    expect(tokenB).not.toBe(tokenA);
    const before = await ledger(m.storeId, 'activated_self');
    const [a, b] = await Promise.all([
      confirm(tokenA, `pact-key-race-a-${++seq}`),
      confirm(tokenB, `pact-key-race-b-${++seq}`),
    ]);
    expect([a.status, b.status].sort(), `${a.text} | ${b.text}`).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.json.error.code).toBe('ALREADY_ACTIVE');
    expect(await ledger(m.storeId, 'activated_self')).toBe(before + 1);
    expect((await activatedRows()).length).toBe(1);
    expect(await isEnabled(m.storeId)).toBe(true); // the loser did not switch the winner's provider off
  });

  it('IN FLIGHT: a FRESH claim with no ledger row yet is a winner mid-flight, so the loser is 409 and does not heal it', async () => {
    await reset();
    const token = await readyToken();
    // claimed just now BY ITS OWN TOKEN: the winner has not enabled or recorded yet. (A row with no claim token at all is
    // an ADMIN activation, which the merchant's own confirm is allowed to finish - see the route test.)
    await seedActivated('pact-inflight-req', 0, 'a-winner-jti-in-flight');
    const before = await ledger(m.storeId, 'activated_self');
    const r = await confirm(token);
    expect(r.status, r.text).toBe(409);
    expect(r.json.error.code).toBe('ALREADY_ACTIVE');
    expect(await isEnabled(m.storeId)).toBe(false);
    expect(await ledger(m.storeId, 'activated_self')).toBe(before);
    expect(await activatedRows()).toEqual(['pact-inflight-req']);
  });

  it('SAME CLAIMANT: a retry carrying the very token that claimed it finishes the half-done activation AT ONCE (no clock)', async () => {
    await reset();
    const token = await readyToken();
    await seedActivated('pact-same-req', 0, jtiOf(token)); // claimed just now by THIS token, then the process died
    const before = await ledger(m.storeId, 'activated_self');
    const r = await confirm(token);
    expect(r.status, r.text).toBe(200);
    expect(await isEnabled(m.storeId)).toBe(true);
    expect(await ledger(m.storeId, 'activated_self')).toBe(before + 1);
    expect(await activatedRows()).toEqual(['pact-same-req']);
    const keyed = await one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM provider_verification_events WHERE ref = 'pact-same-req' AND op = 'activation.activated_self'"
    );
    expect(keyed.n).toBe(1);
  });

  it('A DIFFERENT TOKEN is refused whatever the age of the claim, until the claim is an orphan: fresh and 10 minutes old are both 409', async () => {
    for (const ageMs of [0, 10 * 60_000]) {
      await reset();
      const token = await readyToken();
      await seedActivated(`pact-other-${ageMs}`, ageMs, `someone-elses-jti-${ageMs}`);
      const before = await ledger(m.storeId, 'activated_self');
      const r = await confirm(token);
      expect(r.status, `${ageMs}: ${r.text}`).toBe(409);
      expect(r.json.error.code).toBe('ALREADY_ACTIVE');
      expect(await isEnabled(m.storeId)).toBe(false);
      expect(await ledger(m.storeId, 'activated_self')).toBe(before);
      expect(await activatedRows()).toEqual([`pact-other-${ageMs}`]);
    }
  });

  it('ORPHAN: a claim older than 15 minutes whose claimant never came back is finished by the next confirm once (the request is reused, one ledger row keyed by it)', async () => {
    await reset();
    await seedActivated('pact-crash-req', 20 * 60_000); // an ORPHAN: claimed 20 min ago by a token that never came back, no enable, no ledger row
    const before = await ledger(m.storeId, 'activated_self');
    const token = await readyToken();
    const r = await confirm(token);
    expect(r.status, r.text).toBe(200);
    expect(await isEnabled(m.storeId)).toBe(true);
    expect(await ledger(m.storeId, 'activated_self')).toBe(before + 1);
    const keyed = await one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM provider_verification_events WHERE ref = 'pact-crash-req' AND op = 'activation.activated_self'"
    );
    expect(keyed.n).toBe(1);
    expect(await activatedRows()).toEqual(['pact-crash-req']); // no second request row was created
    // and the activation is now finished: nothing can claim it again
    const again = await preview();
    expect(again.status, again.text).toBe(409);
    expect(again.json.error.code).toBe('ALREADY_ACTIVE');
  });

  it('a merchant-requested activation is CLAIMED by one conditional update: the same request row becomes activated, no second row', async () => {
    await reset();
    await e.PLATFORM_DB.prepare(
      "INSERT INTO provider_activation_requests (id, store_id, provider, status) VALUES ('pact-requested-req', ?1, ?2, 'requested')"
    )
      .bind(m.storeId, PROVIDER)
      .run();
    const before = await ledger(m.storeId, 'activated_self');
    const ok = await confirm(await readyToken());
    expect(ok.status, ok.text).toBe(200);
    expect(await activatedRows()).toEqual(['pact-requested-req']);
    expect(await ledger(m.storeId, 'activated_self')).toBe(before + 1);
    const total = await one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM provider_activation_requests WHERE id = 'pact-requested-req'"
    );
    expect(total.n).toBe(1);
  });

  it('DEACTIVATE then ACTIVATE again is allowed: the slot of a finished activation is freed by the deactivate', async () => {
    const off = await call(`${ADMIN}/${m.storeId}/${PROVIDER}/deactivate`, {
      method: 'POST',
      token: su,
      body: { note: 'turned off, then back on' },
    });
    expect(off.status, off.text).toBeLessThan(300);
    expect(await activatedRows()).toEqual([]);
    await call(`${ADMIN}/${m.storeId}/${PROVIDER}/unblock`, {
      method: 'POST',
      token: su,
      body: {},
    });
    const before = await ledger(m.storeId, 'activated_self');
    const ok = await confirm(await readyToken());
    expect(ok.status, ok.text).toBe(200);
    expect(await ledger(m.storeId, 'activated_self')).toBe(before + 1);
    expect((await activatedRows()).length).toBe(1);
  });

  it('THE INDEXES: a second live activated request, or a second activation ledger row for the same request, is refused by D1', async () => {
    const [live] = await activatedRows();
    expect(live).toBeTruthy();
    await expect(seedActivated('pact-second-live')).rejects.toThrow(/UNIQUE/);
    const ins = (id: string, ref: string | null, op = 'activation.activated_self') =>
      e.PLATFORM_DB.prepare(
        "INSERT INTO provider_verification_events (id, provider, source_store_id, op, ok, mode, ref) VALUES (?1, ?2, ?3, ?4, 1, 'sandbox', ?5)"
      )
        .bind(id, PROVIDER, m.storeId, op, ref)
        .run();
    await ins('pact-key-1', 'pact-dup-ref');
    await expect(ins('pact-key-2', 'pact-dup-ref')).rejects.toThrow(/UNIQUE/);
    await ins('pact-key-3', 'pact-other-ref'); // a different activation
    await ins('pact-key-4', null, 'activation.activated_admin'); // admin rows carry no ref and may repeat
    await ins('pact-key-5', null, 'activation.activated_admin');
    await ins('pact-key-6', 'pact-dup-ref', 'activation.deactivated'); // an event, not an activation: unconstrained
  });
});
