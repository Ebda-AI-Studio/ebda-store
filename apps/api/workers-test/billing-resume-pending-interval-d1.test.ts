/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Resume ("keep my plan", store#995) must clear the WHOLE scheduled plan change. It cleared `pending_plan_code` and left
 * `pending_billing_interval`, so a Business-YEARLY store that scheduled a switch and then kept its plan was asked for the
 * monthly price (999000) instead of the yearly one (8991000). Driver: workerd + the real platform D1 schema + the BUILT
 * Worker (the money routes run on D1 in production, there is no Postgres).
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { accessToken, authState } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  E2E_DB: string;
};
const DAY = 86_400_000;
let ip = 0;
let storeId = '';
let tok = '';
const call = (method: string, path: string, body?: unknown) =>
  e.API.fetch(`https://api.ebda.app/api/v1/stores/${storeId}/billing${path}`, {
    method,
    headers: {
      'cf-connecting-ip': `10.9.0.${ip++ & 255}`,
      authorization: `Bearer ${tok}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
const subRow = () =>
  e.PLATFORM_DB.prepare(
    'SELECT plan_code, billing_interval, pending_plan_code, pending_billing_interval FROM store_subscriptions WHERE store_id = ?1'
  )
    .bind(storeId)
    .first<{
      plan_code: string;
      billing_interval: string;
      pending_plan_code: string | null;
      pending_billing_interval: string | null;
    }>();
const business = DEFAULT_PLAN_SEEDS.find(p => p.code === 'business')!;

describe.skipIf(e.E2E_DB === '1')('keep my plan clears the scheduled change, D1 path', () => {
  it('fixture: a DO store on Business YEARLY, paid by InstaPay, mid-term', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const p of DEFAULT_PLAN_SEEDS)
      await e.PLATFORM_DB.prepare(
        'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor, is_public) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)'
      )
        .bind(
          `plan-${p.code}`,
          p.code,
          p.nameEn,
          p.nameAr,
          p.featureTier,
          JSON.stringify(p.limits),
          p.priceMonthlyMinor,
          p.priceYearlyMinor,
          p.isPublic ? 1 : 0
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
        .bind(`resume-marker-${i}`, k)
        .run();
    const made = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({
        ownerId: 'owner-resume',
        name: 'Resume Shop',
        slug: 'resume-shop',
        operator: true,
      }),
    });
    expect(made.status).toBe(200);
    storeId = ((await made.json()) as { id: string }).id;
    await authState('user:tv:owner-resume', [['set', 'user:tv:owner-resume', '0', {}]]);
    tok = await accessToken({
      userId: 'owner-resume',
      jti: 'j-resume-o',
      role: 'store_admin',
      storeId,
    });
    const start = Date.now() - 30 * DAY;
    await e.PLATFORM_DB.prepare(
      `UPDATE store_subscriptions SET plan_code = 'business', status = 'active', current_period_start = ?2, current_period_end = ?3,
         billing_interval = 'yearly', provider = NULL, billing_method = 'instapay', payment_reference = 'EBD-RESUME1',
         trial_ends_at = NULL, pending_plan_code = NULL, pending_billing_interval = NULL WHERE store_id = ?1`
    )
      .bind(storeId, start, start + 365 * DAY)
      .run();
  });

  it('schedule a switch to Basic monthly, keep my plan: both pending fields null, the InstaPay amount is the YEARLY price', async () => {
    const pick = await call('POST', '/instapay-plan', { planCode: 'basic', interval: 'monthly' });
    expect(pick.status, await pick.clone().text()).toBe(200);
    expect(await subRow()).toMatchObject({
      pending_plan_code: 'basic',
      pending_billing_interval: 'monthly',
    });

    const resume = await call('POST', '/resume');
    expect(resume.status, await resume.clone().text()).toBe(200);
    expect(await subRow()).toEqual({
      plan_code: 'business',
      billing_interval: 'yearly',
      pending_plan_code: null,
      pending_billing_interval: null,
    });

    // The amount comes from the server's own state (never a client number): Business YEARLY, not 999000 monthly.
    const state = await call('GET', '/');
    const body = (await state.json()) as {
      data: {
        billing: {
          pendingBillingInterval: string | null;
          instapay: { amountMinor: number | null };
        };
      };
    };
    expect(state.status, JSON.stringify(body)).toBe(200);
    expect(body.data.billing.pendingBillingInterval).toBeNull();
    expect(business.priceYearlyMinor).toBe(8_991_000);
    expect(body.data.billing.instapay.amountMinor).toBe(business.priceYearlyMinor);
  });
  it('cancel at period end clears BOTH pending columns (the interval pick is not left to price a canceled plan)', async () => {
    await e.PLATFORM_DB.prepare(
      `UPDATE store_subscriptions SET cancel_at_period_end = 0, pending_plan_code = NULL, pending_billing_interval = NULL WHERE store_id = ?1`
    )
      .bind(storeId)
      .run();
    const pick = await call('POST', '/instapay-plan', { planCode: 'basic', interval: 'monthly' });
    expect(pick.status, await pick.clone().text()).toBe(200);
    expect(await subRow()).toMatchObject({
      pending_plan_code: 'basic',
      pending_billing_interval: 'monthly',
    });
    const cancel = await call('POST', '/cancel');
    expect(cancel.status, await cancel.clone().text()).toBe(200);
    expect(await subRow()).toMatchObject({
      pending_plan_code: null,
      pending_billing_interval: null,
    });
    const flag = await e.PLATFORM_DB.prepare(
      'SELECT cancel_at_period_end AS c FROM store_subscriptions WHERE store_id = ?1'
    )
      .bind(storeId)
      .first<{ c: number }>();
    expect(flag?.c).toBe(1);
  });

  it('a card plan change after a stale InstaPay interval pick schedules the plan and drops the pick; the state shown follows', async () => {
    await e.PLATFORM_DB.prepare(
      `UPDATE store_subscriptions SET cancel_at_period_end = 0, provider = 'stub', provider_payment_method_ref = 'tok-resume',
         billing_method = 'card', pending_plan_code = NULL, pending_billing_interval = 'monthly' WHERE store_id = ?1`
    )
      .bind(storeId)
      .run();
    const r = await call('POST', '/change-plan', { planCode: 'basic', expectedAmountMinor: 0 });
    expect(r.status, await r.clone().text()).toBe(200);
    expect(await subRow()).toMatchObject({
      billing_interval: 'yearly',
      pending_plan_code: 'basic',
      pending_billing_interval: null,
    });
    const state = await call('GET', '/');
    const body = (await state.json()) as {
      data: { billing: { pendingBillingInterval: string | null; pendingPlanCode: string | null } };
    };
    expect(body.data.billing.pendingBillingInterval).toBeNull();
    expect(body.data.billing.pendingPlanCode).toBe('basic');
  });
});
