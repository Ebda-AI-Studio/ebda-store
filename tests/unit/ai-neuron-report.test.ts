/**
 * COST-MEASURE-1217: the super-admin neuron report: per store and per plan, median and highest, unknown-token calls counted apart; read-only and
 * behind the same guard as the plan caps report. (The SQL on D1: apps/api/workers-do/ai-call-meter-d1.test.ts.)
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aiNeuronReport, median } from '@api/services/ai-neuron-report';

type Deps = NonNullable<Parameters<typeof aiNeuronReport>[1]>;
type StoreMonthRow = Awaited<ReturnType<Deps['rows']>>['rows'][number];

const read = (p: string) => readFileSync(join(__dirname, '../..', p), 'utf8');
const row = (
  storeId: string | null,
  model: string,
  neurons: number,
  unknownCalls = 0,
  calls = 1
): StoreMonthRow => ({
  storeId,
  model,
  calls,
  knownMilli: neurons * 1000,
  unknownCalls,
});

describe('aiNeuronReport', () => {
  const rows = [
    row('a', '@cf/zai-org/glm-5.3', 100),
    row('a', '@cf/baai/bge-m3', 5, 3),
    row('b', '@cf/zai-org/glm-5.3', 300),
    row('c', '@cf/zai-org/glm-5.3', 50),
    row('d', '@cf/zai-org/glm-5.3', 900),
    row(null, '@cf/baai/bge-m3', 7),
  ];
  const plans: Record<string, string> = { a: 'basic', b: 'basic', c: 'basic', d: 'growth' };
  const deps = {
    rows: async () => ({ rows, truncated: false }),
    plan: async (id: string) => plans[id] ?? null,
  };
  const now = new Date('2026-12-17T12:00:00Z');

  it('per store, sorted high to low, with the model split and the unknown calls apart', async () => {
    const r = await aiNeuronReport(now, deps);
    expect(r.month).toBe('2026-12');
    expect(r.stores.map(s => s.storeId)).toEqual(['d', 'b', 'a', 'c']);
    const a = r.stores.find(s => s.storeId === 'a')!;
    expect(a).toMatchObject({ neurons: 105, unknownCalls: 3, plan: 'basic' });
    expect(a.byModel['@cf/baai/bge-m3']).toBe(5);
    expect(r.unknownCalls).toBe(3);
    expect(r.platformNeurons).toBe(7);
    expect(r.totalNeurons).toBe(105 + 300 + 50 + 900);
  });

  it('per plan: stores, total, median and the highest store', async () => {
    const r = await aiNeuronReport(now, deps);
    const basic = r.plans.find(p => p.plan === 'basic')!;
    expect(basic).toMatchObject({
      stores: 3,
      totalNeurons: 455,
      medianNeurons: 105,
      highestNeurons: 300,
      highestStoreId: 'b',
      unknownCalls: 3,
    });
    expect(r.plans.find(p => p.plan === 'growth')).toMatchObject({ stores: 1, medianNeurons: 900 });
  });

  it('a store whose plan cannot be read is listed under plan null, not dropped', async () => {
    const r = await aiNeuronReport(now, {
      ...deps,
      plan: async () => {
        throw new Error('entitlements down');
      },
    });
    expect(r.stores).toHaveLength(4);
    expect(r.plans.map(p => p.plan)).toEqual([null]);
  });

  it('the month is the Cairo month: late 30 November UTC is already December in Cairo', async () => {
    let since = new Date(0);
    await aiNeuronReport(new Date('2026-11-30T22:30:00Z'), {
      rows: async s => {
        since = s;
        return { rows: [], truncated: false };
      },
      plan: async () => null,
    });
    expect(since.toISOString()).toBe('2026-11-30T22:00:00.000Z');
  });

  it('median of an even and an odd list', () => {
    expect(median([1, 3, 2])).toBe(2);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(median([])).toBe(0);
  });
});

describe('the report is read-only and super-admin only', () => {
  it('the route sits behind requireRole super_admin and the read limiter, loads the service on first use, and writes nothing', () => {
    const route = read('apps/api/src/routes/admin.routes.ts');
    const at = route.indexOf("'/super-admin/ai-neuron-report'");
    expect(at).toBeGreaterThan(0);
    const body = route.slice(at, at + 500);
    expect(body).toContain("requireRole('super_admin')");
    expect(body).toContain('adminReadLimiter');
    expect(body).toContain("await import('../services/ai-neuron-report.js')");
    expect(route).not.toMatch(/^import .* from '..\/services\/ai-neuron-report/m);
    const svc = read('apps/api/src/services/ai-neuron-report.ts');
    expect(svc).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b|\.create\(|\.update\(|\.delete\(/);
  });

  it('no merchant-facing route reads it', () => {
    for (const f of [
      'apps/api/src/routes/ai.routes.ts',
      'apps/api/src/routes/store.routes.ts',
      'apps/api/src/routes/assistant.routes.ts',
    ])
      expect(read(f)).not.toContain('ai_call_meter');
  });
});
