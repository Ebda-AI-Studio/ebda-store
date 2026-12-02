/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * A super-admin enable of a provider on the LEGACY routes leaves the same append-only ledger row as a self-activation, on workerd
 * (Rule M11): the BUILT Worker, the real platform D1 schema, a real StoreDO, Postgres absent. The only stub is the network edge
 * (the `gateway-stub` answers Kashier's Test connection call, vitest.workers.config.mts). Over HTTP, asserted on the D1 rows:
 *   - a store_admin turning a non-manual provider on through `/toggle` is refused 409 CONFIRMATION_REQUIRED and writes nothing;
 *   - the super-admin override turns it on and writes ONE `activation.activated_admin` ledger row;
 *   - when the ledger row cannot be written the enable is REVERTED (the provider is off again, no row), never left on unledgered;
 *   - the daily `provider-activation-ledger-reconcile` job (the existing 04:00 cron, read-only) reports an enabled provider that
 *     has no ledger row, and stops reporting it once its row exists.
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
    get(id: unknown): {
      query(storeId: string, q: unknown[]): Promise<DoAnswer>;
      mutate(storeId: string, m: unknown): Promise<DoAnswer>;
    };
  };
  S3_STUB: { fetch(u: string, i?: RequestInit): Promise<Response> };
  JOBS_WORKFLOW: {
    create(o: { id: string; params: unknown }): Promise<{ id: string }>;
    get(id: string): Promise<{
      status(): Promise<{ status: string; error?: unknown; output?: unknown }>;
    }>;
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

const one = async <T>(sql: string, ...p: unknown[]) =>
  (await e.PLATFORM_DB.prepare(sql)
    .bind(...p)
    .first()) as T;
const ledger = async (storeId: string, provider: string, op: string) =>
  (
    await one<{ n: number }>(
      'SELECT COUNT(*) AS n FROM provider_verification_events WHERE source_store_id = ?1 AND provider = ?2 AND op = ?3',
      storeId,
      provider,
      `activation.${op}`
    )
  ).n;
const stub = (storeId: string) => e.STORE_DO.get(e.STORE_DO.idFromName(storeId));
async function enabledOf(storeId: string, provider: string): Promise<boolean> {
  const a = await stub(storeId).query(storeId, [
    { model: 'PaymentConfig', op: 'findMany', args: { where: { provider, storeId } } },
  ]);
  if (!a.ok) throw new Error(`DO refused: ${a.code}`);
  const rows = (JSON.parse(a.json) as Array<Array<{ isEnabled: boolean }>>)[0];
  expect(rows).toHaveLength(1);
  return Boolean(rows[0].isEnabled);
}
/** The reconcile reports the API Worker really sent: Telegram messages recorded by the gateway stub's `api.telegram.org` branch. */
async function reconcileReports(storeId: string): Promise<string[]> {
  const r = await e.S3_STUB.fetch('https://s3-stub.test/__telegram');
  // only the reports that name THIS store: other test files of the same run share the stub and the platform database
  return ((await r.json()) as string[]).filter(
    t => t.includes('have no activation ledger row') && namesStore(t, storeId)
  );
}
/**
 * Alert text is MASKED before it is sent (D09-087): a run of digits inside a uuid can become `[phone]`, so a plain
 * `includes(storeId)` misses a report for half of the random store ids. Match the masked token instead: every `[..]` placeholder
 * stands for any characters, everything else must equal the store id.
 */
function namesStore(text: string, storeId: string): boolean {
  if (text.includes(storeId)) return true;
  return [...text.matchAll(/([0-9a-f[\]a-z-]{8,})\/[a-z]+/g)].some(m => {
    const token = m[1];
    if (!token.includes('[')) return false;
    const re = new RegExp(
      '^' +
        token
          .split(/\[[a-z]+\]/)
          .map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('.{1,16}') +
        '$'
    );
    return re.test(storeId);
  });
}
async function jobOutput(): Promise<{ status: string; output?: unknown; error?: unknown }> {
  const id = `ledger-reconcile-${crypto.randomUUID()}`;
  await e.JOBS_WORKFLOW.create({
    id,
    params: {
      fn: 'provider-activation-ledger-reconcile',
      event: { name: 'inngest/scheduled.timer', id, data: {} },
    },
  });
  const inst = await e.JOBS_WORKFLOW.get(id);
  for (let i = 0; i < 150; i++) {
    const s = await inst.status();
    if (['complete', 'errored', 'terminated'].includes(s.status)) return s;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('the reconcile job did not finish');
}

describe.skipIf(e.E2E_DB === '1')(
  'super-admin provider enable on the legacy routes, workerd + D1',
  () => {
    let m: Merchant;
    let su = '';
    const toggle = (token: string, enabled: boolean) =>
      call(`/payment-settings/store/${m.storeId}/${PROVIDER}/toggle`, {
        method: 'POST',
        token,
        body: { enabled },
      });

    it('fixture: a merchant, a super admin, Kashier credentials saved through the real route (the sandbox check passes)', async () => {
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
          .bind(`pae-marker-${i}`, k)
          .run();
      m = await bootstrapMerchant('pae', { live: false, look: false });
      await authState('user:tv:super-pae', [['set', 'user:tv:super-pae', '0', {}]]);
      su = await identityAccessToken({ sub: 'super-pae', stores: [], pa: 'super_admin' });
      const saved = await call(`/payment-settings/store/${m.storeId}/${PROVIDER}/credentials`, {
        method: 'PUT',
        token: m.token,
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
      expect(saved.status, saved.text).toBeLessThan(300);
      expect(await enabledOf(m.storeId, PROVIDER)).toBe(false);
    });

    it('a store_admin turning it on through /toggle is refused 409 CONFIRMATION_REQUIRED and writes nothing', async () => {
      const r = await toggle(m.token, true);
      expect(r.status, r.text).toBe(409);
      expect(r.json.error.code).toBe('CONFIRMATION_REQUIRED');
      expect(await enabledOf(m.storeId, PROVIDER)).toBe(false);
      expect(await ledger(m.storeId, PROVIDER, 'activated_admin')).toBe(0);
    });

    it('the super-admin override turns it on and writes ONE activation.activated_admin ledger row', async () => {
      const r = await toggle(su, true);
      expect(r.status, r.text).toBeLessThan(300);
      expect(await enabledOf(m.storeId, PROVIDER)).toBe(true);
      expect(await ledger(m.storeId, PROVIDER, 'activated_admin')).toBe(1);
      const row = await one<{ mode: string; ok: number }>(
        "SELECT mode, ok FROM provider_verification_events WHERE source_store_id = ?1 AND op = 'activation.activated_admin'",
        m.storeId
      );
      expect(row).toEqual({ mode: 'sandbox', ok: 1 });
    });

    it('REVERT: when the ledger row cannot be written the enable is undone, never left on unledgered', async () => {
      const off = await toggle(su, false);
      expect(off.status, off.text).toBeLessThan(300);
      expect(await enabledOf(m.storeId, PROVIDER)).toBe(false);
      const before = await ledger(m.storeId, PROVIDER, 'activated_admin');
      // make the ledger insert fail, exactly where production would fail it
      await e.PLATFORM_DB.exec(
        "CREATE TRIGGER pae_break_ledger BEFORE INSERT ON provider_verification_events WHEN NEW.op = 'activation.activated_admin' BEGIN SELECT RAISE(ABORT, 'ledger unavailable'); END"
      );
      try {
        const r = await toggle(su, true);
        expect(r.status, r.text).toBeGreaterThanOrEqual(500);
        expect(await enabledOf(m.storeId, PROVIDER)).toBe(false);
        expect(await ledger(m.storeId, PROVIDER, 'activated_admin')).toBe(before);
      } finally {
        await e.PLATFORM_DB.exec('DROP TRIGGER pae_break_ledger');
      }
      // and with the ledger back, the same enable goes through and is recorded
      const ok = await toggle(su, true);
      expect(ok.status, ok.text).toBeLessThan(300);
      expect(await ledger(m.storeId, PROVIDER, 'activated_admin')).toBe(before + 1);
    });

    it('CLEAN: every enabled provider has its ledger row, so the daily job sends no report', async () => {
      // Kashier is on with its activated_admin row, and nothing else is on without one
      expect(await enabledOf(m.storeId, PROVIDER)).toBe(true);
      const run = await jobOutput();
      expect(run.status, JSON.stringify(run)).toBe('complete');
      expect(await reconcileReports(m.storeId)).toEqual([]);
    });

    it('the daily reconcile job reports an enabled provider with no ledger row (ONE P1 naming store and provider), and is READ-ONLY', async () => {
      // a provider switched on by a path that skipped the ledger: a config created AFTER the ledger's first row, enabled, no row
      const wrote = await stub(m.storeId).mutate(m.storeId, {
        ops: [
          {
            model: 'PaymentConfig',
            op: 'create',
            args: {
              data: {
                id: crypto.randomUUID(),
                storeId: m.storeId,
                provider: 'fawry',
                isEnabled: true,
                isDefault: false,
                testMode: true,
                displayName: 'Fawry',
              },
            },
          },
        ],
      });
      expect(wrote.ok, JSON.stringify(wrote)).toBe(true);
      // the alert throttle (5 min per level + title) lives in AuthState and survives between local runs: start from an open slot
      // (the title carries the count, and test files of one run share the platform database, so open every plausible count)
      for (let n = 1; n <= 6; n++) {
        const title = `${n} enabled provider(s) have no activation ledger row`;
        const throttle = `lock:alert-throttle:p1:0::${title.length}:${title}`;
        await authState(throttle, [['del', throttle]]);
      }
      const rowsBefore = await one<{ n: number }>(
        'SELECT COUNT(*) AS n FROM provider_verification_events'
      );
      const first = await jobOutput();
      expect(first.status, JSON.stringify(first)).toBe('complete');
      // the report: exactly ONE P1 for the run, naming this store and the provider
      // (the send runs on the Worker's own clock: poll for it instead of assuming it landed the instant the workflow completed)
      let reports = await reconcileReports(m.storeId);
      for (let i = 0; i < 60 && reports.length === 0; i++) {
        await new Promise(r => setTimeout(r, 100));
        reports = await reconcileReports(m.storeId);
      }
      const dump = JSON.stringify(
        await (await e.S3_STUB.fetch('https://s3-stub.test/__telegram')).json()
      ).slice(-1500);
      expect(reports, dump).toHaveLength(1);
      // the platform D1 persists across files, so a report may name several stores: find THIS store's (masked ids tolerated)
      expect(namesStore(reports[0], m.storeId), reports[0]).toBe(true);
      expect(reports[0]).toContain('/fawry');
      expect(reports[0]).toContain('P1');
      // read-only: the unledgered provider is still on (the job reports it, it never switches it off) and no ledger row appeared
      expect(await enabledOf(m.storeId, 'fawry')).toBe(true);
      expect(
        (await one<{ n: number }>('SELECT COUNT(*) AS n FROM provider_verification_events')).n
      ).toBe(rowsBefore.n);
      await e.PLATFORM_DB.prepare(
        "INSERT INTO provider_verification_events (id, provider, source_store_id, op, ok, mode) VALUES ('pae-fawry-row', 'fawry', ?1, 'activation.activated_admin', 1, 'sandbox')"
      )
        .bind(m.storeId)
        .run();
      const second = await jobOutput();
      expect(second.status, JSON.stringify(second)).toBe('complete');
      expect(await enabledOf(m.storeId, 'fawry')).toBe(true);
    });
  }
);
