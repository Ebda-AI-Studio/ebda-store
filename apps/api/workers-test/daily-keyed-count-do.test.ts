/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Prod alert 2026-12-02 (group 7-money): "job failed: order-created-stuck-sweep ... AppError: key used for another operation".
 * The hourly sweep asks each Durable Object store for once-a-UTC-day keyed counts. The COD receipt count was keyed
 * `cod-receipt-stale:<day>` but its window arguments were built from `Date.now()`, so the SECOND tick of a day sent the same
 * key with different arguments and the store's money-op marker refused it (IDEMPOTENCY_KEY_REUSED). Proven here against the
 * BUILT Worker's StoreDO `moneyOp` with the sweep's own argument builders: two ticks an hour apart on one day are a genuine
 * replay (same answer, same countedAt), the next day is a fresh count, and a key reused with other arguments is still refused.
 *
 * Run: npm run -w apps/api cf:gen-route-table && npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/daily-keyed-count-do.test.ts
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { codReceiptStaleCountCall, journalStaleCountCall } from '../src/lib/jobs/daily-keyed-count';

type Answer = { ok: true; json: string } | { ok: false; code: string; status?: number };
const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  E2E_DB: string;
  PLATFORM_DB: {
    prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } };
  };
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      moneyOp(storeId: string, op: string, argsJson: string, key?: string): Promise<Answer>;
    };
  };
};

const HOUR = 3_600_000;
// 2026-12-02 10:15Z and 11:15Z: two hourly ticks of one UTC day; 2026-12-03 00:15Z: the next day.
const T1 = Date.parse('2026-12-02T10:15:00Z');
const T2 = T1 + HOUR;
const NEXT_DAY = Date.parse('2026-12-03T00:15:00Z');

describe.skipIf(e.E2E_DB === '1')('daily keyed counts of the stuck sweep on a DO store', () => {
  let storeId = '';
  const op = async (name: string, call: { args: unknown; key: string }) =>
    e.STORE_DO.get(e.STORE_DO.idFromName(storeId)).moneyOp(
      storeId,
      name,
      JSON.stringify(call.args),
      call.key
    );

  it('fixture: a DO store', async () => {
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
    const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({
        ownerId: 'owner-dkc',
        name: 'dkc',
        slug: 'dkc-store',
        operator: true,
      }),
    });
    expect(created.status, await created.clone().text()).toBe(200);
    storeId = ((await created.json()) as { id: string }).id;
  });

  for (const [name, build] of [
    ['codReceiptStaleCount', (t: number) => codReceiptStaleCountCall(t, 30)],
    ['journalStaleCount', (t: number) => journalStaleCountCall(t, 72)],
  ] as const) {
    it(`${name}: the second tick of the day is a replay (no IDEMPOTENCY_KEY_REUSED), the next day counts afresh`, async () => {
      const first = await op(name, build(T1));
      expect(first.ok, JSON.stringify(first)).toBe(true);
      const second = await op(name, build(T2));
      expect(second.ok, `second tick of the day: ${JSON.stringify(second)}`).toBe(true);
      // a genuine replay: the stored answer, countedAt included (the sweep reports a count once a day by that stamp)
      expect((second as { json: string }).json).toBe((first as { json: string }).json);

      const next = build(NEXT_DAY);
      expect(next.key).not.toBe(build(T1).key);
      const fresh = await op(name, next);
      expect(fresh.ok, JSON.stringify(fresh)).toBe(true);
    });
  }

  it('the marker still refuses a day key reused with other arguments (the guard is intact)', async () => {
    const c = codReceiptStaleCountCall(T1, 30);
    const other = await op('codReceiptStaleCount', {
      args: { ...c.args, paidBeforeMs: c.args.paidBeforeMs - 1 },
      key: c.key,
    });
    expect(other.ok).toBe(false);
    expect((other as { code: string }).code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});
