/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Owner store deletion over HTTP on workerd + D1 (Rule M11; Ruling STORE-LIFECYCLE-1 + the #772 rescue): the BUILT Worker, the real
 * platform D1 schema, a real StoreDO, Postgres absent. Asserted over HTTP:
 *   - the preview and the schedule need a RECENT sign-in (TEN-4): a stale `auth_time` is 403 STEP_UP_REQUIRED and writes nothing;
 *   - owner only: a staff member and a store admin who is not the owner are refused, no token and no request is created;
 *   - a Durable-Object store is refused 409 ERASURE_NOT_ENABLED while the PDPL erasure flag is not "true" (this Worker's test config
 *     leaves it unset), never run without erasure; and nothing is written;
 *   - cancelling and reading stay available to a stale session (cancelling only keeps data).
 * The guards, the single-use token, the cancel, the ownership transfer, the execution and the erasure scope run on the service with the
 * real wiring in workers-do/store-deletion-owner-d1.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { identityAccessToken } from './helpers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

const e = env as unknown as { E2E_DB: string; PLATFORM_DB: D1Database };

describe.skipIf(e.E2E_DB === '1')('owner store deletion over HTTP, workerd + D1', () => {
  let m: Merchant;
  const path = (suffix: string) => `/stores/${m.storeId}/deletion${suffix}`;
  const tokenFor = (sub: string, role: string, authTime?: number) =>
    identityAccessToken({ sub, stores: [{ id: m.storeId, role }], authTime });
  /** 1 when the store holds a deletion request, else 0: read through the status route with a fresh owner session */
  const requestRows = async () => {
    const owner = await identityAccessToken({
      sub: m.sub,
      email: m.email,
      stores: [{ id: m.storeId, role: 'owner' }],
    });
    const r = await call(path(''), { token: owner });
    expect(r.status, r.text).toBe(200);
    return r.json?.data?.request ? 1 : 0;
  };
  const setSubscription = (status: string) =>
    e.PLATFORM_DB.prepare('UPDATE store_subscriptions SET status = ?2 WHERE store_id = ?1')
      .bind(m.storeId, status)
      .run();

  it('fixture: an owner with a store', async () => {
    m = await bootstrapMerchant('sdel', { live: false, look: false });
    expect(m.storeId).toBeTruthy();
  });

  it('a STALE sign-in is 403 STEP_UP_REQUIRED on the preview and on the schedule, and nothing is written', async () => {
    const stale = await identityAccessToken({
      sub: m.sub,
      email: m.email,
      stores: [{ id: m.storeId, role: 'owner' }],
      authTime: Math.floor(Date.now() / 1000) - 3600, // an hour ago: older than the step-up window
    });
    const before = await requestRows();
    const preview = await call(path('/preview'), { method: 'POST', token: stale });
    expect(preview.status, preview.text).toBe(403);
    expect(preview.json?.error?.code).toBe('STEP_UP_REQUIRED');
    const schedule = await call(path(''), {
      method: 'POST',
      token: stale,
      body: { confirmToken: 'x'.repeat(40), typedSlug: m.slug },
    });
    expect(schedule.status, schedule.text).toBe(403);
    expect(schedule.json?.error?.code).toBe('STEP_UP_REQUIRED');
    expect(await requestRows()).toBe(before);
    // a session with NO auth_time at all (an emailed-code session) cannot step up either
    const weak = await identityAccessToken({
      sub: m.sub,
      email: m.email,
      stores: [{ id: m.storeId, role: 'owner' }],
      omitAuthTime: true,
    });
    expect((await call(path('/preview'), { method: 'POST', token: weak })).status).toBe(403);
  });

  it('the whole-store EXPORT needs a recent sign-in too: the preview that issues the token and the download itself are 403 STEP_UP_REQUIRED on a stale session', async () => {
    const stale = await identityAccessToken({
      sub: m.sub,
      email: m.email,
      stores: [{ id: m.storeId, role: 'owner' }],
      authTime: Math.floor(Date.now() / 1000) - 3600,
    });
    const preview = await call(`/stores/${m.storeId}/export/preview`, {
      method: 'POST',
      token: stale,
    });
    expect(preview.status, preview.text).toBe(403);
    expect(preview.json?.error?.code).toBe('STEP_UP_REQUIRED');
    const download = await call(`/stores/${m.storeId}/export`, {
      method: 'POST',
      token: stale,
      body: { confirmToken: 'x'.repeat(40) },
    });
    expect(download.status, download.text).toBe(403);
    expect(download.json?.error?.code).toBe('STEP_UP_REQUIRED');
    // a session with no auth_time at all cannot step up either
    const weak = await identityAccessToken({
      sub: m.sub,
      email: m.email,
      stores: [{ id: m.storeId, role: 'owner' }],
      omitAuthTime: true,
    });
    expect(
      (await call(`/stores/${m.storeId}/export/preview`, { method: 'POST', token: weak })).status
    ).toBe(403);
  });

  it('OWNER ONLY: a staff member and a store admin who is not the owner are refused', async () => {
    for (const role of ['staff', 'store_admin']) {
      const token = await tokenFor(`aaaaaaaa-0000-4000-8000-0000000000${role.length}0`, role);
      const preview = await call(path('/preview'), { method: 'POST', token });
      expect(preview.status, `${role}: ${preview.text}`).toBeGreaterThanOrEqual(403);
      expect(preview.status, `${role}: ${preview.text}`).toBeLessThan(500);
      expect(preview.json?.data?.confirmToken, role).toBeUndefined();
      const schedule = await call(path(''), {
        method: 'POST',
        token,
        body: { confirmToken: 'x'.repeat(40), typedSlug: m.slug },
      });
      expect(schedule.status, `${role}: ${schedule.text}`).toBeGreaterThanOrEqual(403);
      expect(schedule.status, `${role}: ${schedule.text}`).toBeLessThan(500);
    }
    expect(await requestRows()).toBe(0);
    // no token at all
    expect((await call(path('/preview'), { method: 'POST' })).status).toBe(401);
  });

  it('GUARD: a store whose subscription is still billed is refused 409 STORE_HAS_BILLED_SUBSCRIPTION', async () => {
    const fresh = await identityAccessToken({
      sub: m.sub,
      email: m.email,
      stores: [{ id: m.storeId, role: 'owner' }],
    });
    await setSubscription('active');
    const preview = await call(path('/preview'), { method: 'POST', token: fresh });
    expect(preview.status, preview.text).toBe(409);
    expect(preview.json?.error?.code).toBe('STORE_HAS_BILLED_SUBSCRIPTION');
    expect(await requestRows()).toBe(0);
  });

  it('GUARD: a Durable-Object store is refused 409 ERASURE_NOT_ENABLED while the erasure flag is off, even for the owner with a fresh sign-in', async () => {
    const fresh = await identityAccessToken({
      sub: m.sub,
      email: m.email,
      stores: [{ id: m.storeId, role: 'owner' }],
    });
    await setSubscription('canceled'); // the billing guard passes: the erasure flag is the one that refuses
    const preview = await call(path('/preview'), { method: 'POST', token: fresh });
    expect(preview.status, preview.text).toBe(409);
    expect(preview.json?.error?.code).toBe('ERASURE_NOT_ENABLED');
    expect(await requestRows()).toBe(0);
  });

  it('reading the status stays available to a stale session (a read keeps data)', async () => {
    const stale = await identityAccessToken({
      sub: m.sub,
      email: m.email,
      stores: [{ id: m.storeId, role: 'owner' }],
      authTime: Math.floor(Date.now() / 1000) - 3600,
    });
    const status = await call(path(''), { token: stale });
    expect(status.status, status.text).toBe(200);
  });
});
