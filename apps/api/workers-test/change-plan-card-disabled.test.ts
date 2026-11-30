/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * POST /billing/change-plan with card billing off (BILLING_PROVIDER=none, the production setting) is a typed CLIENT answer:
 * 409 CARD_BILLING_DISABLED with Arabic + English text, not a 500 from a plain Error (Sentry "Card billing is disabled
 * (BILLING_PROVIDER=none)"). Driver: the BUILT Worker on workerd. `API_ZONE` carries BILLING_PROVIDER=none
 * (vitest.workers.config.mts); the default `API` worker (stub provider) is not touched.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { accessToken } from './helpers';

const e = env as unknown as {
  API_ZONE: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  E2E_DB: string;
};
let ip = 0;

describe.skipIf(e.E2E_DB === '1')('change-plan with card billing off', () => {
  it('answers 409 CARD_BILLING_DISABLED with ar + en messages, on change-plan', async () => {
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
        .bind(`cardoff-marker-${i}`, k)
        .run();
    const made = await e.API_ZONE.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({
        ownerId: 'owner-cardoff',
        name: 'Card Off Shop',
        slug: 'card-off-shop',
        operator: true,
      }),
    });
    expect(made.status).toBe(200);
    const storeId = ((await made.json()) as { id: string }).id;
    const tok = await accessToken({
      userId: 'owner-cardoff',
      jti: 'j-cardoff-o',
      role: 'store_admin',
      storeId,
    });
    const post = (path: string, body: unknown) =>
      e.API_ZONE.fetch(`https://api.ebda.app/api/v1/stores/${storeId}/billing/${path}`, {
        method: 'POST',
        headers: {
          'cf-connecting-ip': `10.7.0.${ip++ & 255}`,
          authorization: `Bearer ${tok}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    const r = await post('change-plan', { planCode: 'growth' });
    const j = (await r.json()) as {
      success: boolean;
      error: {
        code: string;
        message: string;
        details?: { messageAr?: string; messageEn?: string };
      };
    };
    expect(r.status, JSON.stringify(j)).toBe(409);
    expect(j.error.code).toBe('CARD_BILLING_DISABLED');
    expect(j.error.details?.messageEn).toContain('Ebda Store');
    expect(j.error.details?.messageAr).toContain('«ابدأ ستور»');
    // the sibling card route was already a typed 409 (unchanged)
    const c = await post('checkout', { planCode: 'growth', interval: 'monthly' });
    expect(c.status).toBe(409);
  });
});
