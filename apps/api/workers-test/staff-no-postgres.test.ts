/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * The staff surface (routes/staff.routes.ts + routes/staff-invite.routes.ts) on the Postgres-less Worker.
 * Production 2026-11-30: POST /stores/:id/staff raised the P1 `api.worker.postgres_removed` (Prisma `user.create`, the shadow
 * profile write) although the invite went through, because the write was attempted-and-swallowed. Every case here also asserts
 * `/__dev/pg-reaches` is EMPTY: the relational client throws POSTGRES_REMOVED on any touch and counts it, so reintroducing a
 * Prisma call in a handler fails this file (see the mutation line in the PR).
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/staff-no-postgres.test.ts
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
const freshIp = () => `10.81.${(ip >> 8) & 255}.${ip++ & 255}`;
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
async function pgReaches(reset = false): Promise<string> {
  const r = await e.API.fetch(`https://api.ebda.app/__dev/pg-reaches${reset ? '?reset=1' : ''}`);
  const j = (await r.json()) as { reaches: Array<{ label: string; stack: string }> };
  return j.reaches
    .map(x => `${x.label} @ ${x.stack.split('\n').find(l => l.includes('/src/')) ?? ''}`)
    .join('\n');
}
async function createStore(ownerId: string, slug: string): Promise<string> {
  const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
    method: 'POST',
    body: JSON.stringify({ ownerId, name: slug, slug, operator: true }),
  });
  expect(created.status).toBe(200);
  const id = ((await created.json()) as { id: string }).id;
  await e.PLATFORM_DB.prepare(
    "UPDATE store_subscriptions SET plan_code = 'growth', status = 'active' WHERE store_id = ?1"
  )
    .bind(id)
    .run();
  await authState(`user:tv:${ownerId}`, [['set', `user:tv:${ownerId}`, '0', {}]]);
  return id;
}
async function memberRows(storeId: string): Promise<string[]> {
  const r = await e.PLATFORM_DB.prepare('SELECT user_id FROM store_staff WHERE store_id = ?1')
    .bind(storeId)
    .all<{ user_id: string }>();
  return (r.results ?? []).map(x => x.user_id);
}
async function inviteRows(storeId: string): Promise<Array<{ email: string; status: string }>> {
  const r = await e.PLATFORM_DB.prepare(
    'SELECT email, status FROM staff_invites WHERE store_id = ?1'
  )
    .bind(storeId)
    .all<{ email: string; status: string }>();
  return r.results ?? [];
}

describe.skipIf(e.E2E_DB === '1')('staff surface on the Postgres-less Worker', () => {
  const ownerA = 'owner-staff-a';
  const ownerB = 'owner-staff-b';
  let storeA = '';
  let storeB = '';
  let headersA: Record<string, string> = {};
  let headersB: Record<string, string> = {};
  const newInvitee = (n: string) => ({
    email: `${n}@staff-test.invalid`,
    firstName: 'Sara',
    lastName: 'Staff',
  });

  it('fixture: two stores on D1 + DO, each with its owner', async () => {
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
        .bind(`staff-marker-${i}`, k)
        .run();
    storeA = await createStore(ownerA, 'staff-shop-a');
    storeB = await createStore(ownerB, 'staff-shop-b');
    const ta = await identityAccessToken({ sub: ownerA, stores: [{ id: storeA, role: 'owner' }] });
    const tb = await identityAccessToken({ sub: ownerB, stores: [{ id: storeB, role: 'owner' }] });
    headersA = { authorization: `Bearer ${ta}`, 'x-store-id': storeA };
    headersB = { authorization: `Bearer ${tb}`, 'x-store-id': storeB };
    await pgReaches(true);
  }, 60_000);

  it('owner invites a NEW address: 201, one D1 membership, no secret in the answer, zero Postgres reaches', async () => {
    const res = await call(`/stores/${storeA}/staff`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ ...newInvitee('new-one'), password: 'Sup3r-secret-pw!' }),
    });
    const text = await res.text();
    expect(res.status, text).toBe(201);
    expect(text).not.toContain('Sup3r-secret-pw');
    expect(text).not.toMatch(/token|passwordHash|!pending/i);
    const body = JSON.parse(text) as { data: { user: { id: string; role: string } } };
    expect(body.data.user.role).toBe('staff');
    expect(await memberRows(storeA)).toEqual([body.data.user.id]);
    expect(await pgReaches()).toBe('');
  }, 60_000);

  it('the list shows the new member (identity facts + D1 membership), still no Postgres', async () => {
    const res = await call(`/stores/${storeA}/staff`, { headers: headersA });
    const text = await res.text();
    expect(res.status, text).toBe(200);
    const j = JSON.parse(text) as { data: { staff: Array<{ membershipId: string; id: string }> } };
    expect(j.data.staff).toHaveLength(1);
    expect(j.data.staff[0].membershipId).toBeTruthy();
    expect(await pgReaches()).toBe('');
  });

  it('a body that asks for owner / super_admin cannot grant it: the member is staff', async () => {
    const res = await call(`/stores/${storeA}/staff`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ ...newInvitee('escalate'), role: 'super_admin', storeId: storeB }),
    });
    const text = await res.text();
    expect(res.status, text).toBe(201);
    expect((JSON.parse(text) as { data: { user: { role: string } } }).data.user.role).toBe('staff');
    expect(await memberRows(storeB)).toEqual([]); // the route's storeId decides, never the body
    expect(await pgReaches()).toBe('');
  });

  it('an address that already has an account gets an invitation row for THIS store only; a re-invite supersedes it', async () => {
    const existing = `${crypto.randomUUID()}@exit-test.invalid`; // the accounts stub answers created:false for a uuid local part
    const post = () =>
      call(`/stores/${storeA}/staff`, {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({ email: existing, firstName: 'Old', lastName: 'Hand' }),
      });
    const first = await post();
    expect(first.status, await first.clone().text()).toBe(202);
    expect(await first.json()).toEqual({ success: true, data: { status: 'invitation_sent' } });
    const second = await post();
    expect(second.status).toBe(202);
    const rows = (await inviteRows(storeA)).filter(r => r.email === existing);
    expect(rows.filter(r => r.status === 'pending')).toHaveLength(1);
    expect(rows.filter(r => r.status === 'revoked')).toHaveLength(1);
    expect(await inviteRows(storeB)).toEqual([]);
    expect(await pgReaches()).toBe('');
  });

  it('a staff caller and an owner of ANOTHER store are refused; store B is not reachable through store A', async () => {
    const staffToken = await identityAccessToken({
      sub: 'staff-caller',
      stores: [{ id: storeA, role: 'staff' }],
    });
    const asStaff = await call(`/stores/${storeA}/staff`, {
      method: 'POST',
      headers: { authorization: `Bearer ${staffToken}`, 'x-store-id': storeA },
      body: JSON.stringify(newInvitee('by-staff')),
    });
    expect(asStaff.status).toBe(403);
    const crossStore = await call(`/stores/${storeA}/staff`, {
      method: 'POST',
      headers: headersB,
      body: JSON.stringify(newInvitee('cross-store')),
    });
    expect(crossStore.status).toBe(403);
    const crossList = await call(`/stores/${storeA}/staff`, { headers: headersB });
    expect(crossList.status).toBe(403);
    expect((await memberRows(storeA)).length).toBe(2);
    expect(await pgReaches()).toBe('');
  });

  it('remove: the membership goes, a store B route cannot remove store A staff, no Postgres', async () => {
    const [victim] = await memberRows(storeA);
    const wrong = await call(`/stores/${storeB}/staff/${victim}`, {
      method: 'DELETE',
      headers: headersB,
    });
    expect(wrong.status).toBe(404);
    expect(await memberRows(storeA)).toContain(victim);
    const res = await call(`/stores/${storeA}/staff/${victim}`, {
      method: 'DELETE',
      headers: headersA,
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await memberRows(storeA)).not.toContain(victim);
    expect(await pgReaches()).toBe('');
  });

  it('pending invitations list and revoke stay on D1', async () => {
    const list = await call(`/stores/${storeA}/staff/invites`, { headers: headersA });
    expect(list.status).toBe(200);
    const inv = ((await list.json()) as { data: { invites: Array<{ id: string }> } }).data.invites;
    expect(inv.length).toBeGreaterThan(0);
    const del = await call(`/stores/${storeA}/staff/invites/${inv[0].id}`, {
      method: 'DELETE',
      headers: headersA,
    });
    expect(del.status).toBe(200);
    expect(await pgReaches()).toBe('');
  });
});
