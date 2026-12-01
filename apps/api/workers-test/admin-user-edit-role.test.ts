/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * PUT /admin/users/:id keeps the role it was not asked to change. The super-admin edit form had no `staff` option, showed a staff
 * user as "customer" and re-sent role=customer with every save: editing a name demoted (or, on the identity-managed path, was
 * refused for) a staff user. The server now treats an absent `role`, or one equal to the stored role, as "no change", refuses
 * a role outside the set with a 400 and a grant of `staff` with a 409, and still audits (and revokes sessions for) a real change.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/admin-user-edit-role.test.ts
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { authState, identityAccessToken } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  E2E_DB: string;
  PLATFORM_DB: {
    prepare(sql: string): {
      bind(...v: unknown[]): {
        run(): Promise<unknown>;
        all<T>(): Promise<{ results?: T[] }>;
      };
    };
  };
  TEST_PLATFORM_MIGRATIONS: unknown[];
};

const BASE = 'https://api.ebda.app/api/v1';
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
let ip = 0;
const freshIp = () => `10.82.${(ip >> 8) & 255}.${ip++ & 255}`;
const call = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  e.API.fetch(`${BASE}${path}`, {
    ...init,
    redirect: 'manual',
    headers: {
      'cf-connecting-ip': freshIp(),
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  });
async function auditRows(userId: string): Promise<Array<{ meta: string }>> {
  const r = await e.PLATFORM_DB.prepare(
    "SELECT meta FROM platform_audit_log WHERE action = 'user.updated' AND target_id = ?1"
  )
    .bind(userId)
    .all<{ meta: string }>();
  return r.results ?? [];
}

describe.skipIf(e.E2E_DB === '1')(
  'super-admin user edit keeps the role it was not asked to change',
  () => {
    const superId = 'super-role-edit';
    let superHeaders: Record<string, string> = {};
    // the accounts stub (vitest.workers.config.mts) answers role 'staff' for this prefix; a real staff member is an identity row
    const staffId = 'role-staff-1';
    const put = (id: string, body: unknown) =>
      call(`/admin/users/${id}`, {
        method: 'PUT',
        headers: superHeaders,
        body: JSON.stringify(body),
      });
    const roleOf = async (id: string) => {
      const r = await call(`/admin/users/${id}`, { headers: superHeaders });
      const text = await r.text();
      expect(r.status, text).toBe(200);
      return (JSON.parse(text) as { data: { user: { role: string; firstName: string } } }).data
        .user;
    };

    it('fixture: a staff account (stub prefix), a fresh super-admin session', async () => {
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
          .bind(`role-edit-marker-${i}`, k)
          .run();
      for (const u of [superId, staffId])
        await authState(`user:tv:${u}`, [['set', `user:tv:${u}`, '0', {}]]);
      superHeaders = {
        authorization: `Bearer ${await identityAccessToken({ sub: superId, stores: [], pa: 'super_admin' })}`,
      };
      expect((await roleOf(staffId)).role).toBe('staff');
    }, 90_000);

    it("editing a staff user's name keeps role = staff (the form body that echoes the loaded role)", async () => {
      const loaded = await call(`/admin/users/${staffId}`, { headers: superHeaders });
      const u = ((await loaded.json()) as { data: { user: Record<string, string> } }).data.user;
      // exactly what the edit form sends for a name edit: identity fields, the loaded role and status
      const res = await put(staffId, {
        firstName: 'Sarah',
        lastName: u.lastName,
        email: u.email,
        role: u.role,
        status: u.status,
        isActive: u.status === 'active',
      });
      expect(res.status, await res.clone().text()).toBe(200);
      expect((await roleOf(staffId)).role).toBe('staff');
      for (const r of await auditRows(staffId)) expect(r.meta).not.toContain('role');
    }, 60_000);

    it('an absent role is no change: role stays staff, no role in the audit row', async () => {
      const res = await put(staffId, { firstName: 'Sarah' });
      expect(res.status, await res.clone().text()).toBe(200);
      expect((await roleOf(staffId)).role).toBe('staff');
      for (const r of await auditRows(staffId)) expect(r.meta).not.toContain('role');
    }, 60_000);

    it('the stale form body (role=customer for a staff user) is refused, never applied', async () => {
      const demote = await put(staffId, { firstName: 'Sarah', role: 'customer' });
      expect(demote.status).toBe(409);
      expect((await roleOf(staffId)).role).toBe('staff');
    }, 60_000);

    it('a role equal to the stored one is no change: no role in the audit row, no session revocation path', async () => {
      const adminId = 'role-admin-1'; // stub: store_admin
      await authState(`user:tv:${adminId}`, [['set', `user:tv:${adminId}`, '0', {}]]);
      const res = await put(adminId, { firstName: 'Adam', role: 'store_admin' });
      expect(res.status, await res.clone().text()).toBe(200);
      const rows = await auditRows(adminId);
      expect(rows).toHaveLength(1);
      expect(rows[0].meta).toContain('"changedFields":"firstName"');
      expect(rows[0].meta).not.toContain('role');
    }, 60_000);

    it('a role outside the allowed set is a 400 and changes nothing', async () => {
      for (const role of ['owner', 'root', '', null, 7]) {
        const res = await put(staffId, { role });
        expect(res.status, JSON.stringify(role)).toBe(400);
      }
      expect((await roleOf(staffId)).role).toBe('staff');
    }, 60_000);

    it('staff cannot be GRANTED through this endpoint (409)', async () => {
      const res = await put(superId, { role: 'staff' });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'STAFF_ROLE_VIA_INVITE'
      );
    });

    it('a real role change still works, is audited with from/to, and sits behind the step-up guard', async () => {
      const stale = await call(`/admin/users/${staffId}`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${await identityAccessToken({ sub: superId, stores: [], pa: 'super_admin', authTime: Math.floor(Date.now() / 1000) - 3_600 })}`,
        },
        body: JSON.stringify({ role: 'store_admin' }),
      });
      expect(stale.status).toBe(403);
      expect((await auditRows(staffId)).filter(r => r.meta.includes('store_admin'))).toHaveLength(
        0
      ); // refused: nothing written
      const res = await put(staffId, { role: 'store_admin' });
      expect(res.status, await res.clone().text()).toBe(200);
      const changed = (await auditRows(staffId)).filter(r => r.meta.includes('"from":"staff"'));
      expect(changed).toHaveLength(1);
      expect(changed[0].meta).toContain('"to":"store_admin"');
    }, 60_000);

    // Live finding 2026-12-01 (verifier #28): a NAME-only edit was blocked by the step-up dialog because the whole PUT sat behind
    // requireRecentLogin. The step-up now guards only a credential-class change, decided in the handler.
    const staleHeaders = async () => ({
      authorization: `Bearer ${await identityAccessToken({ sub: superId, stores: [], pa: 'super_admin', authTime: Math.floor(Date.now() / 1000) - 3_600 })}`,
    });
    const putStale = async (id: string, body: unknown) =>
      call(`/admin/users/${id}`, {
        method: 'PUT',
        headers: await staleHeaders(),
        body: JSON.stringify(body),
      });

    it('a NAME-only edit saves on a stale sign-in: 200, no step-up', async () => {
      const loaded = await call(`/admin/users/${staffId}`, { headers: superHeaders });
      const u = ((await loaded.json()) as { data: { user: Record<string, string> } }).data.user;
      // the real form body for a name edit: names + the loaded e-mail (equal = no change)
      const res = await putStale(staffId, {
        firstName: 'Nadia',
        lastName: u.lastName,
        email: u.email,
      });
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await res.clone().text()).not.toContain('STEP_UP_REQUIRED');
    }, 60_000);

    it('a role change, a status change and an e-mail change each answer 403 STEP_UP_REQUIRED on a stale sign-in, and write nothing', async () => {
      const before = (await auditRows(staffId)).length;
      for (const body of [
        { role: 'store_admin' },
        { status: 'suspended' },
        { email: 'someone-else@exit-test.invalid' },
        { firstName: 'Nadia', status: 'inactive' },
        // a tenant selector is not a free field: naming a store needs the step-up like role / status
        { firstName: 'Nadia', storeId: '00000000-0000-4000-8000-000000000001' },
      ]) {
        const res = await putStale(staffId, body);
        expect(res.status, JSON.stringify(body)).toBe(403);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
          'STEP_UP_REQUIRED'
        );
      }
      expect((await auditRows(staffId)).length).toBe(before);
    }, 60_000);

    it('an unknown user id is a 404', async () => {
      const res = await put('nouser-1', { firstName: 'Nobody' });
      expect(res.status).toBe(404);
    });
  }
);
