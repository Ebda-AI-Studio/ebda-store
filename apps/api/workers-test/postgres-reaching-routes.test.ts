/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Routes that reached the removed Postgres client on the Worker (audit 2026-11-30, docs/cf/neon-zero-remaining.md). Every case
 * asserts `/__dev/pg-reaches` is EMPTY after the request: the relational client counts any touch, swallowed or not.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/postgres-reaching-routes.test.ts
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { accessToken, authState, identityAccessToken } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  E2E_DB: string;
  PLATFORM_DB: {
    prepare(sql: string): {
      bind(...v: unknown[]): { run(): Promise<unknown>; all<T>(): Promise<{ results?: T[] }> };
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
];
let ip = 0;
const freshIp = () => `10.91.${(ip >> 8) & 255}.${ip++ & 255}`;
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
    .map(
      x =>
        `${x.label} @ ${x.stack.split('\n').find(l => l.includes('/src/')) ?? x.stack.split('\n')[0]}`
    )
    .join('\n');
}
async function createStore(ownerId: string, slug: string): Promise<string> {
  const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
    method: 'POST',
    body: JSON.stringify({ ownerId, name: slug, slug, operator: true }),
  });
  expect(created.status).toBe(200);
  const id = ((await created.json()) as { id: string }).id;
  await authState(`user:tv:${ownerId}`, [['set', `user:tv:${ownerId}`, '0', {}]]);
  return id;
}

describe.skipIf(e.E2E_DB === '1')('routes that reached Postgres on the Worker', () => {
  const superId = 'super-pgclass';
  let su = '';
  it('fixture: D1 migrated, cutover markers set, super_admin token', async () => {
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
        .bind(`pgc-marker-${i}`, k)
        .run();
    await authState(`user:tv:${superId}`, [['set', `user:tv:${superId}`, '0', {}]]);
    su = await accessToken({ userId: superId, jti: 'j-pgc-super', role: 'super_admin' });
    await pgReaches(true);
  }, 60_000);

  describe('B1 PUT /admin/platform-vat', () => {
    const vat = {
      enabled: true,
      rate: 14,
      mode: 'exclusive',
      trn: '123456789',
      legalName: 'Ebda AI Studio',
    };
    it('a super_admin updates the platform VAT: 200, D1 row written, audit row, zero Postgres reaches', async () => {
      const res = await call('/admin/platform-vat', {
        method: 'PUT',
        headers: { authorization: `Bearer ${su}` },
        body: JSON.stringify(vat),
      });
      const text = await res.text();
      expect(await pgReaches(), 'relational reaches').toBe('');
      expect(res.status, text).toBe(200);
      const row = await e.PLATFORM_DB.prepare(
        "SELECT value FROM system_settings WHERE key = 'ebda.vat'"
      )
        .bind()
        .all<{ value: string }>();
      expect(JSON.parse(row.results![0]!.value)).toMatchObject({ enabled: true, rate: 14 });
      const audit = await e.PLATFORM_DB.prepare(
        "SELECT count(*) AS n FROM platform_audit_log WHERE action = 'platform_vat.updated'"
      )
        .bind()
        .all<{ n: number }>();
      expect(audit.results![0]!.n, 'audit row').toBeGreaterThanOrEqual(1);
      const read = await call('/admin/platform-vat', {
        headers: { authorization: `Bearer ${su}` },
      });
      expect(((await read.json()) as { data: { vat: { rate: number } } }).data.vat.rate).toBe(14);
    });
    it('the guard still refuses an acting account that identity says is not an active super_admin (TAX-8)', async () => {
      // the token CLAIMS super_admin; the identity service (account of record) says store_admin for this id
      await authState('user:tv:plain-pgclass', [['set', 'user:tv:plain-pgclass', '0', {}]]);
      const forged = await accessToken({
        userId: 'plain-pgclass',
        jti: 'j-pgc-plain',
        role: 'super_admin',
      });
      const before = await e.PLATFORM_DB.prepare(
        "SELECT value FROM system_settings WHERE key = 'ebda.vat'"
      )
        .bind()
        .all<{ value: string }>();
      const res = await call('/admin/platform-vat', {
        method: 'PUT',
        headers: { authorization: `Bearer ${forged}` },
        body: JSON.stringify({ ...vat, rate: 5 }),
      });
      expect(res.status).toBeGreaterThanOrEqual(401);
      expect(res.status).toBeLessThan(500);
      const after = await e.PLATFORM_DB.prepare(
        "SELECT value FROM system_settings WHERE key = 'ebda.vat'"
      )
        .bind()
        .all<{ value: string }>();
      expect(after.results![0]!.value).toBe(before.results![0]!.value);
      expect(await pgReaches()).toBe('');
    });
  });

  describe('B2 POST /auth/logout-all (store-less account)', () => {
    const logoutAll = async (userId: string) => {
      await authState(`user:tv:${userId}`, [['set', `user:tv:${userId}`, '0', {}]]);
      const token = await accessToken({ userId, jti: `j-${userId}`, role: 'store_admin' });
      return call('/auth/logout-all', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
    };
    it('answers 200 once the identity service revoked the sessions, with zero Postgres reaches', async () => {
      await pgReaches(true);
      const res = await logoutAll('merchant-logoutall');
      const text = await res.text();
      expect(await pgReaches(), 'relational reaches').toBe('');
      expect(res.status, text).toBe(200);
    });
    it('answers an error (never success) when the identity revocation fails', async () => {
      await pgReaches(true);
      const res = await logoutAll('revokefail-logoutall');
      const body = await res.text();
      expect(res.status, body).toBe(503);
      expect(body).toContain('IDENTITY_UNAVAILABLE');
      expect(body).not.toContain('All sessions revoked');
    });
  });

  describe('B3 DELETE /auth/me (store-less account)', () => {
    const del = async (userId: string, jti = `j-${userId}`) => {
      await authState(`user:tv:${userId}`, [['set', `user:tv:${userId}`, '0', {}]]);
      const token = await accessToken({ userId, jti, role: 'store_admin' });
      return call('/auth/me', { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
    };
    const deletedAudit = async (userId: string): Promise<number> =>
      ((
        await e.PLATFORM_DB.prepare(
          "SELECT count(*) AS n FROM platform_audit_log WHERE action = 'user.account.deleted' AND actor_id = ?1"
        )
          .bind(userId)
          .all<{ n: number }>()
      ).results ?? [])[0]!.n;
    it('closes the account at the identity service, audits it, answers 200: zero Postgres reaches', async () => {
      await pgReaches(true);
      const res = await del('merchant-delme');
      const text = await res.text();
      expect(await pgReaches(), 'relational reaches').toBe('');
      expect(res.status, text).toBe(200);
      expect(await deletedAudit('merchant-delme')).toBe(1);
    });
    it('fails with NO closure record when the identity step fails (nothing is half-applied)', async () => {
      await pgReaches(true);
      const res = await del('statusfail-delme');
      const body = await res.text();
      expect(res.status, body).toBe(503);
      expect(body).toContain('IDENTITY_UNAVAILABLE');
      expect(await deletedAudit('statusfail-delme')).toBe(0);
    });
    it('an owner of a live billed store still gets 409 and nothing is changed', async () => {
      const storeId = await createStore('owner-delme', 'delme-shop');
      await e.PLATFORM_DB.prepare(
        "UPDATE store_subscriptions SET plan_code = 'growth', status = 'active' WHERE store_id = ?1"
      )
        .bind(storeId)
        .run();
      const res = await del('owner-delme');
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'OWNER_HAS_LIVE_BILLED_STORE'
      );
      expect(await deletedAudit('owner-delme')).toBe(0);
    });
  });

  describe('B4 PUT /auth/me (store-less account)', () => {
    const put = async (userId: string, body: unknown) => {
      await authState(`user:tv:${userId}`, [['set', `user:tv:${userId}`, '0', {}]]);
      const token = await accessToken({ userId, jti: `j-${userId}`, role: 'store_admin' });
      return call('/auth/me', {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
    };
    it('writes the profile at the identity service and answers the profile shape: zero Postgres reaches', async () => {
      await pgReaches(true);
      // Name-only edit: a phone change needs a recent sign-in, which this legacy token (no auth_time) cannot show; that rule is
      // pinned by profile-phone-step-up.test.ts. This test is about the Postgres-free write path.
      const res = await put('merchant-putme', { firstName: 'Mona' });
      const text = await res.text();
      expect(await pgReaches(), 'relational reaches').toBe('');
      expect(res.status, text).toBe(200);
      const user = (JSON.parse(text) as { data: { user: Record<string, unknown> } }).data.user;
      expect(user).toMatchObject({ id: 'merchant-putme', role: 'store_admin' });
      expect(Object.keys(user)).toEqual(
        expect.arrayContaining([
          'id',
          'email',
          'firstName',
          'lastName',
          'phone',
          'role',
          'avatar',
          'emailVerified',
        ])
      );
    });
    it('an account the identity service does not know is a 404, not a success', async () => {
      const res = await put('nouser-putme', { firstName: 'Ghost' });
      expect(res.status).toBe(404);
      expect(await pgReaches()).toBe('');
    });
  });

  describe('B5 queue job ebda-ads-conversion', () => {
    it('acks (resolves, does not throw into a retry loop) and reaches no Postgres on the Worker', async () => {
      await pgReaches(true);
      const ran = await e.API.fetch('https://api.ebda.app/__dev/run-event', {
        method: 'POST',
        body: JSON.stringify({
          name: 'ebda-ads/conversion.requested',
          data: { name: 'CompleteRegistration', eventId: 'evt-pgc-1', userId: 'merchant-ads-1' },
        }),
      });
      expect(ran.status).toBe(200);
      const jobs = (
        (await ran.json()) as { jobs: Array<{ id: string; ok: boolean; error?: string }> }
      ).jobs;
      expect(jobs.map(j => j.id)).toContain('ebda-ads-conversion');
      expect(jobs.filter(j => !j.ok)).toEqual([]);
      expect(await pgReaches(), 'relational reaches').toBe('');
    });
  });

  describe('B6 a deleted store answers 404 on every store-scoped route', () => {
    it('store -> delete -> GET store + two other store-scoped routes are 404; a live store is 200; another tenant is refused', async () => {
      const ownerA = 'owner-b6-a';
      const ownerB = 'owner-b6-b';
      const live = await createStore(ownerA, 'b6-live'); // first = the billing parent, which cannot be deleted
      const doomed = await createStore(ownerA, 'b6-doomed');
      const other = await createStore(ownerB, 'b6-other');
      const ta = await identityAccessToken({
        sub: ownerA,
        stores: [
          { id: doomed, role: 'owner' },
          { id: live, role: 'owner' },
        ],
      });
      const tb = await identityAccessToken({ sub: ownerB, stores: [{ id: other, role: 'owner' }] });
      const asA = (id: string) => ({ authorization: `Bearer ${ta}`, 'x-store-id': id });
      const routes = (id: string) => [
        `/stores/${id}`,
        `/stores/${id}/products`,
        `/stores/${id}/categories`,
      ];

      for (const r of routes(live)) {
        const ok = await call(r, { headers: asA(live) });
        expect(ok.status, `${r} before: ${await ok.clone().text()}`).toBe(200);
      }
      const del = await call(`/stores/${doomed}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${su}`, 'x-store-id': doomed },
      });
      // shop deletion is on hold: the delete is refused by name and the store stays readable
      expect(del.status, await del.clone().text()).toBe(409);
      expect(((await del.json()) as { error: { code: string } }).error.code).toBe(
        'STORE_DELETION_ON_HOLD'
      );
      for (const r of routes(doomed)) {
        const ok = await call(r, { headers: asA(doomed) });
        expect(ok.status, `${r} after the refusal: ${await ok.clone().text()}`).toBe(200);
      }
      // a store that is already deleted: the state is set on its directory row
      await e.PLATFORM_DB.prepare('UPDATE stores SET deleted_at = ?2 WHERE id = ?1')
        .bind(doomed, Date.now())
        .run();
      await pgReaches(true);
      for (const r of routes(doomed)) {
        const res = await call(r, { headers: asA(doomed) });
        const body = await res.text();
        expect(res.status, `${r}: ${body}`).toBe(404);
        expect(await pgReaches(true), `${r} reaches`).toBe('');
      }
      // the deletion itself stays re-runnable (anonymisation / identity erase retry): the gate does not 404 it
      const again = await call(`/stores/${doomed}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${su}`, 'x-store-id': doomed },
      });
      expect(await again.clone().text()).not.toContain('STORE_NOT_FOUND');
      for (const r of routes(live)) {
        const ok = await call(r, { headers: asA(live) });
        expect(ok.status, `${r} after: ${await ok.clone().text()}`).toBe(200);
      }
      // another tenant's store is still refused for a caller who does not own it (as before the fix)
      const cross = await call(`/stores/${other}`, {
        headers: { authorization: `Bearer ${ta}`, 'x-store-id': other },
      });
      expect([403, 404]).toContain(cross.status);
      const own = await call(`/stores/${other}`, {
        headers: { authorization: `Bearer ${tb}`, 'x-store-id': other },
      });
      expect(own.status).toBe(200);
    });
  });

  describe('B7 admin push routes (status, broadcast, broadcasts)', () => {
    it('answer from the store DO / D1 with zero Postgres reaches', async () => {
      const owner = 'owner-b7';
      const storeId = await createStore(owner, 'b7-shop');
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, 1, ?4)'
      )
        .bind('b7-feat-push', storeId, 'push_notifications', Date.now())
        .run();
      const token = await identityAccessToken({
        sub: owner,
        stores: [{ id: storeId, role: 'owner' }],
      });
      const h = { authorization: `Bearer ${token}`, 'x-store-id': storeId };
      await pgReaches(true);
      for (const [m, path, body, status] of [
        ['GET', `/admin/stores/${storeId}/push/status`, undefined, 200],
        ['GET', `/admin/stores/${storeId}/push/broadcasts`, undefined, 200],
        [
          'POST',
          `/admin/stores/${storeId}/push/broadcast`,
          { titleEn: 'Hi', titleAr: 'اهلا', bodyEn: 'Sale', bodyAr: 'تخفيض' },
          409, // PUSH_CHANNEL_DISABLED: the channel is off until the merchant turns it on
        ],
      ] as const) {
        const res = await call(path, {
          method: m,
          headers: h,
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const text = await res.text();
        expect(await pgReaches(true), `${m} ${path} reaches`).toBe('');
        expect(res.status, `${m} ${path}: ${text}`).toBe(status);
        if (path.endsWith('/status'))
          expect(JSON.parse(text).data).toEqual({ available: true, subscribers: 0 });
      }
    });
  });
});
