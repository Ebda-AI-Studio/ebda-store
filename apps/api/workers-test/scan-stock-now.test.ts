/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * "Scan now" on the built Worker: the owner of a shop starts each stock scan once an hour. The owner of another shop and a staff
 * member of the same shop are refused, and a refused call never uses up the hour of the shop.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/scan-stock-now.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { accessToken, authState, ENV_DB } from './helpers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

const db = (
  env as unknown as {
    PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  }
).PLATFORM_DB;

const KINDS = ['reorder', 'low-stock', 'deadstock'] as const;
const STAFF = 'role-staff-scan-now';
const SUPER = 'super-scan-now';

const JOBS = {
  reorder: ['stock-reorder-scan-on-demand', 'stock/reorder-scan-requested'],
  'low-stock': ['stock-low-stock-alert-on-demand', 'stock/low-stock-scan-requested'],
  deadstock: ['stock-deadstock-scan-on-demand', 'stock/deadstock-scan-requested'],
} as const;
const workflow = (
  env as unknown as {
    JOBS_WORKFLOW: {
      create(o: { id: string; params: unknown }): Promise<unknown>;
      get(id: string): Promise<{
        status(): Promise<{
          status: string;
          error?: unknown;
          __LOCAL_DEV_STEP_OUTPUTS: Array<Record<string, unknown>>;
        }>;
      }>;
    };
  }
).JOBS_WORKFLOW;

/**
 * Runs the real on-demand job of the built Worker and returns the outputs of its steps (the workflow itself returns nothing):
 * first what the plan rule said, then, only if it went on, the result of the scan.
 */
async function runJob([fn, event]: readonly [string, string], storeId: string) {
  const id = `t-${fn}-${crypto.randomUUID()}`;
  await workflow.create({ id, params: { fn, event: { name: event, id, data: { storeId } } } });
  const run = await workflow.get(id);
  for (let i = 0; i < 200; i++) {
    const s = await run.status();
    if (s.status === 'complete') return s.__LOCAL_DEV_STEP_OUTPUTS;
    if (['errored', 'terminated'].includes(s.status))
      throw new Error(`${fn}: ${JSON.stringify(s.error)}`);
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`${fn} did not finish`);
}

describe.skipIf(ENV_DB())('scan stock now', () => {
  let superToken = '';
  let mine: Merchant;
  let other: Merchant;
  let staffToken = '';
  const scan = (kind: string, token: string) =>
    call(`/stores/${mine.storeId}/stock/${kind}-scan/run-now`, { method: 'POST', token, body: {} });

  beforeAll(async () => {
    mine = await bootstrapMerchant('scannowmine', { live: false, look: false });
    other = await bootstrapMerchant('scannowotherone', { live: false, look: false });
    // a real member of the shop: only the role stands between them and the scan
    await db
      .prepare('INSERT INTO store_staff (id, store_id, user_id) VALUES (?1, ?2, ?3)')
      .bind('staff-scan-now', mine.storeId, STAFF)
      .run();
    await authState(`user:tv:${STAFF}`, [['set', `user:tv:${STAFF}`, '0', {}]]);
    await authState(`user:tv:${SUPER}`, [['set', `user:tv:${SUPER}`, '0', {}]]);
    superToken = await accessToken({ userId: SUPER, jti: 'j-scan-now-su', role: 'super_admin' });
    staffToken = await accessToken({ userId: STAFF, jti: 'j-scan-now-staff', role: 'staff' });
  }, 120_000);

  it.each(KINDS)(
    '%s: another shop and a staff member are refused, the owner runs it once an hour',
    async kind => {
      const stranger = await scan(kind, other.token);
      expect(stranger.status, stranger.text).toBe(403);
      expect(stranger.json.error.message).toBe('You do not have access to this store');

      const staff = await scan(kind, staffToken);
      expect(staff.status, staff.text).toBe(403);
      expect(staff.json.error.code).toBe('FORBIDDEN');

      const first = await scan(kind, mine.token);
      expect(first.status, first.text).toBe(202);

      const again = await scan(kind, mine.token);
      expect(again.status, again.text).toBe(429);
      expect(again.json.error.details.messageAr).toContain('آخر ساعة');
    },
    60_000
  );

  // [shop, what the super admin sets, the scans the shop has]
  const ALL = [...KINDS];
  const AI_ONLY = ['reorder', 'deadstock'];
  const SHOPS: Array<
    [string, { plan?: [string, string]; off?: Record<string, boolean> }, string[]]
  > = [
    ['trial', {}, ALL],
    ['basic', { plan: ['basic', 'active'] }, AI_ONLY],
    ['lapsed', { plan: ['free', 'canceled'] }, []], // what the end of a trial without payment writes
    ['business', { plan: ['business', 'active'] }, ALL],
    [
      'alertsoff',
      { plan: ['business', 'active'], off: { 'inventory.stock_alerts': false } },
      AI_ONLY,
    ],
    [
      'stockoff',
      { plan: ['business', 'active'], off: { 'inventory.basic': false } },
      ['low-stock'],
    ],
  ];

  it.each(SHOPS)(
    '%s shop: the route, the job and the screen give the same answer for each scan',
    async (name, set, has) => {
      const shop = await bootstrapMerchant(`scanplan${name}`, { live: false, look: false });
      const admin = async (path: string, body: unknown) => {
        const res = await call(`/admin/stores/${shop.storeId}/${path}`, {
          method: 'PUT',
          token: superToken,
          body,
        });
        expect(res.status, res.text).toBe(200);
      };
      const press = (kind: string, token = shop.token) =>
        call(`/stores/${shop.storeId}/stock/${kind}-scan/run-now`, {
          method: 'POST',
          token,
          body: {},
        });
      if (set.plan) await admin('subscription', { planCode: set.plan[0], status: set.plan[1] });
      if (set.off) await admin('features', set.off);

      const get = async (path: string) =>
        (await call(`/stores/${shop.storeId}/${path}`, { token: shop.token })).json.data;
      const screen: Record<string, boolean> = {
        reorder: (await get('stock/reorder-suggestions')).scanAvailable,
        'low-stock': (await get('my-features')).features['inventory.stock_alerts'],
        deadstock: (await get('stock/deadstock-flags')).scanAvailable,
      };
      // the page names a plan only when the plan is the reason
      const { scanUpgradeTo } = await get('stock/reorder-suggestions');
      if (screen.reorder || set.off) expect(scanUpgradeTo).toBeNull();
      else expect(scanUpgradeTo.code).toBe('basic');
      for (const kind of KINDS) {
        const ok = has.includes(kind);
        expect(screen[kind], `${kind} button`).toBe(ok);

        const res = await press(kind);
        expect(res.status, `${kind} route: ${res.text}`).toBe(ok ? 202 : 403);
        if (!ok) {
          expect(res.json.error.code).toBe('FEATURE_DISABLED');
          // an upgrade is offered only when the plan is the reason
          expect(!!res.json.upgradeTo).toBe(!set.off);
          expect((await press(kind, superToken)).status, 'super admin: the job skips too').toBe(
            403
          );
        }

        const [rule, ...scanned] = await runJob(JOBS[kind], shop.storeId);
        expect(rule?.allowed, `${kind} job: ${JSON.stringify(rule)}`).toBe(ok);
        expect(scanned.length > 0, `${kind} job went on to scan`).toBe(ok);
      }

      // a refused press did not use up the hour: with the feature there, the first press runs
      await admin('subscription', { planCode: 'business', status: 'active' });
      await admin('features', { 'inventory.basic': true, 'inventory.stock_alerts': true });
      for (const kind of KINDS) {
        const res = await press(kind);
        expect(res.status, `${kind} after the upgrade: ${res.text}`).toBe(
          has.includes(kind) ? 429 : 202
        );
      }
    },
    120_000
  );

  it('no sign-in: refused', async () => {
    const res = await call(`/stores/${mine.storeId}/stock/reorder-scan/run-now`, {
      method: 'POST',
      body: {},
    });
    expect(res.status).toBe(401);
  });
});
