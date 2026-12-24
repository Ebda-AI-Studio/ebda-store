/**
 * PLAN-AI-1 / register row 3682, wired: the status for the 80% / 100% notice, the check before the model call, and the
 * store-scoped meter read on the platform D1. Ahmad 12-22: no allowance number is set yet (null = unlimited), so the default
 * wiring reads nothing and refuses nothing.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { PLATFORM_MIGRATION_SQL } from '../helpers/platform-migrations';
import {
  AI_PLAN_ALLOWANCE_CODE,
  aiAllowanceStatus,
  assertPlanAiAllowance,
} from '../../apps/api/src/services/ai-plan-allowance';
import { PLAN_AI_ALLOWANCE } from '../../apps/api/src/lib/ai/plan-allowance';
import { meterCall, meterRawStoreModels } from '../../packages/repo/src/platform/ai-call-meter';

const milli = (n: number) => n * 1000;
const deps = (
  table: Record<string, number | null>,
  used: number,
  plan: string | null = 'growth'
) => ({
  table,
  planCode: vi.fn(async () => plan),
  usedMilli: vi.fn(async () => used),
});

describe('no number set (the shipped state): unlimited, nothing read, nothing refused', () => {
  it('the shipped table is empty', () => {
    expect(PLAN_AI_ALLOWANCE).toEqual({});
  });
  it('status is unlimited and the guard returns without reading the plan or the meter', async () => {
    const d = deps({}, milli(10_000_000));
    expect(await aiAllowanceStatus('S1', new Date(), d)).toMatchObject({
      state: 'ok',
      unlimited: true,
    });
    await expect(assertPlanAiAllowance('S1', { deps: d })).resolves.toBeUndefined();
    expect(d.planCode).not.toHaveBeenCalled();
    expect(d.usedMilli).not.toHaveBeenCalled();
  });
  it('a plan whose entry is null is unlimited even when another plan has a number', async () => {
    const d = deps({ growth: null, starter: 1000 }, milli(10_000_000));
    await expect(assertPlanAiAllowance('S1', { deps: d })).resolves.toBeUndefined();
    expect((await aiAllowanceStatus('S1', new Date(), d)).unlimited).toBe(true);
  });
});

describe('with a number', () => {
  const table = { starter: 1000, growth: 5000 };
  it('warns from 80% and blocks from 100%, with the percentage and the neurons used', async () => {
    expect(await aiAllowanceStatus('S1', new Date(), deps(table, milli(3999)))).toMatchObject({
      state: 'ok',
      pct: 79,
    });
    expect(await aiAllowanceStatus('S1', new Date(), deps(table, milli(4000)))).toMatchObject({
      state: 'warn',
      pct: 80,
      usedNeurons: 4000,
      allowanceNeurons: 5000,
    });
    expect(await aiAllowanceStatus('S1', new Date(), deps(table, milli(5000)))).toMatchObject({
      state: 'blocked',
      pct: 100,
    });
  });
  it('refuses the call at 100% with 402 and the "upgrade or wait" message in both languages, before any model call', async () => {
    await expect(
      assertPlanAiAllowance('S1', { deps: deps(table, milli(5000)) })
    ).rejects.toMatchObject({
      statusCode: 402,
      code: AI_PLAN_ALLOWANCE_CODE,
      details: { messageEn: expect.stringMatching(/upgrade your plan or wait for next month/i) },
    });
    await expect(
      assertPlanAiAllowance('S1', { deps: deps(table, milli(5000)) })
    ).rejects.toMatchObject({
      details: { messageAr: expect.any(String) },
    });
  });
  it('allows a call below the allowance and refuses one whose estimate crosses it', async () => {
    await expect(
      assertPlanAiAllowance('S1', { deps: deps(table, milli(4000)) })
    ).resolves.toBeUndefined();
    await expect(
      assertPlanAiAllowance('S1', { deps: deps(table, milli(4900)), estimateMilli: milli(101) })
    ).rejects.toMatchObject({ code: AI_PLAN_ALLOWANCE_CODE });
    await expect(
      assertPlanAiAllowance('S1', { deps: deps(table, milli(4900)), estimateMilli: milli(100) })
    ).resolves.toBeUndefined();
  });
  it('a plan that cannot be read gets the smallest number, never unlimited', async () => {
    const d = deps(table, milli(1000), null);
    await expect(assertPlanAiAllowance('S1', { deps: d })).rejects.toMatchObject({
      code: AI_PLAN_ALLOWANCE_CODE,
    });
  });
});

describe('the meter read is scoped to ONE store', () => {
  it('sums only the asked store, and every store when none is asked (the report)', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(PLATFORM_MIGRATION_SQL);
    for (const id of ['S1', 'S2'])
      db.prepare(`INSERT INTO stores (id, name, slug, owner_id) VALUES (?, ?, ?, 'o')`).run(
        id,
        id,
        id
      );
    const stmt = (sql: string, v: unknown[]) =>
      /^\s*(select|with)/i.test(sql)
        ? { results: db.prepare(sql).all(...(v as never[])), meta: { changes: 0 } }
        : {
            results: [],
            meta: { changes: Number(db.prepare(sql).run(...(v as never[])).changes) },
          };
    const d1 = {
      prepare: (sql: string) => ({
        bind: (...v: unknown[]) => ({
          all: async () => stmt(sql, v),
          run: async () => stmt(sql, v),
          first: async () => stmt(sql, v).results[0] ?? null,
        }),
      }),
    };
    const base = {
      feature: 'f',
      model: 'm',
      outcome: 'ok',
      inputTokens: 1,
      outputTokens: 1,
      cachedInputTokens: null,
      rateVersion: 'v',
      rateNote: null,
      at: 1_000,
    };
    await meterCall(d1, { ...base, id: 'a', storeId: 'S1', neuronsMilli: 700 } as never);
    await meterCall(d1, { ...base, id: 'b', storeId: 'S2', neuronsMilli: 9000 } as never);
    const one = await meterRawStoreModels(d1, 0, 10_000, 50, 'S1');
    expect(one.map(r => [r.storeId, Number(r.knownMilli)])).toEqual([['S1', 700]]);
    const all = await meterRawStoreModels(d1, 0, 10_000, 50);
    expect(all.map(r => r.storeId).sort()).toEqual(['S1', 'S2']);
  });
});
