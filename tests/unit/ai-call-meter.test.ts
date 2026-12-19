/**
 * COST-MEASURE-1217: the neuron meter's arithmetic, its rate table, and a source sweep that fails when a Workers AI model call is made without
 * being recorded. (The writes on workerd + D1: apps/api/workers-do/ai-call-meter-d1.test.ts.)
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { NEURON_RATES, RATE_VERSION, neuronsMilli } from '@api/lib/ai/neuron-rates';
import { loadMeterSql, recordAiCall } from '@api/lib/ai/call-meter';

// The row recorded for one call, captured where it would be written (the pure row logic is not exported on its own).
// The meter writes to the platform D1 and nowhere else - no Postgres fallback - so the harness is a fake D1 that names the
// columns it was given, exactly as the real binding would.
const written = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const GENERAL_COLUMNS = [
  'id',
  'store_id',
  'feature',
  'model',
  'outcome',
  'input_tokens',
  'output_tokens',
  'cached_input_tokens',
  'neurons_milli',
  'rate_version',
  'rate_note',
  'calls',
  'created_at',
];
const HOURLY_COLUMNS = [
  'id',
  'store_id',
  'feature',
  'model',
  'outcome',
  'rate_version',
  'calls',
  'created_at',
];
vi.mock('@api/cf/bindings', () => ({
  cfBindings: () => ({
    PLATFORM_DB: {
      prepare: (sql: string) => ({
        bind: (...values: unknown[]) => ({
          run: async () => {
            const columns = sql.includes('cached_input_tokens') ? GENERAL_COLUMNS : HOURLY_COLUMNS;
            const row: Record<string, unknown> = {};
            columns.forEach((c, i) => (row[c] = values[i]));
            written.push({
              storeId: row.store_id,
              feature: row.feature,
              model: row.model,
              outcome: row.outcome,
              inputTokens: row.input_tokens ?? null,
              outputTokens: row.output_tokens ?? null,
              cachedInputTokens: row.cached_input_tokens ?? null,
              neuronsMilli: row.neurons_milli ?? null,
              rateVersion: row.rate_version ?? null,
              rateNote: row.rate_note ?? null,
            });
            return {};
          },
        }),
      }),
    },
  }),
  cfWaitUntil: (p: Promise<unknown>) => p,
}));
// the meter loads its SQL lazily once; after that a write starts in the same tick, which rowOf reads
beforeAll(() => loadMeterSql());
function rowOf(e: Parameters<typeof recordAiCall>[0]) {
  written.length = 0;
  recordAiCall(e);
  return written[0] as Record<string, unknown>;
}
const tokensOf = (reply: unknown) => {
  const r = rowOf({
    storeId: 's',
    feature: 'f',
    model: '@cf/zai-org/glm-5.3',
    outcome: 'ok',
    reply,
  });
  return {
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    cachedInputTokens: r.cachedInputTokens,
  };
};
const meterRow = rowOf;

const ROOT = join(__dirname, '../..');
const SRC = join(ROOT, 'apps/api/src');

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|mjs)$/.test(n) && !/\.(test|d)\.ts$/.test(n)) out.push(p);
  }
  return out;
}
const sources = walk(SRC);
const text = (p: string) => readFileSync(p, 'utf8');
const rel = (p: string) => relative(ROOT, p);

describe('the rate table', () => {
  it('every Workers AI model named in the source has a rate (a model in use without one fails here)', () => {
    const files = [...sources, join(ROOT, 'packages/shared/src/foundation/smart-layer/models.ts')];
    const used = new Set<string>();
    for (const f of files)
      for (const m of text(f).matchAll(/'(@cf\/[a-z0-9._/-]+)'/gi)) used.add(m[1]!);
    expect(used.size).toBeGreaterThan(4);
    const missing = [...used].filter(m => !NEURON_RATES[m]);
    expect(missing).toEqual([]);
  });

  it('the arithmetic: tokens x neurons per million, in milli-neurons', () => {
    expect(neuronsMilli('@cf/openai/gpt-oss-120b', 1_000_000, 1_000_000)).toBe(
      (31818 + 68182) * 1000
    );
    expect(neuronsMilli('@cf/zai-org/glm-5.3', 1000, 200)).toBe(
      Math.round((1000 * 127273 + 200 * 400000) / 1000)
    );
    expect(neuronsMilli('@cf/baai/bge-m3', 1000, null)).toBe(Math.round((1000 * 1075) / 1000)); // input-only price
    expect(RATE_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('an unknown token count or an unknown model gives NULL neurons, never 0', () => {
    expect(neuronsMilli('@cf/zai-org/glm-5.3', null, 5)).toBeNull();
    expect(neuronsMilli('@cf/zai-org/glm-5.3', 5, null)).toBeNull();
    expect(neuronsMilli('@cf/unknown/model', 5, 5)).toBeNull();
  });
});

describe('the row of one call', () => {
  it('reads the token counts either shape of reply carries; nothing readable is null, not 0', () => {
    expect(tokensOf({ usage: { prompt_tokens: 7, completion_tokens: 3 } })).toEqual({
      inputTokens: 7,
      outputTokens: 3,
      cachedInputTokens: null,
    });
    expect(tokensOf({ result: { usage: { input_tokens: 4, output_tokens: 2 } } })).toEqual({
      inputTokens: 4,
      outputTokens: 2,
      cachedInputTokens: null,
    });
    expect(tokensOf({ data: [[0.1]] })).toEqual({
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
    });
    expect(tokensOf(null)).toEqual({
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
    });
    expect(tokensOf({ usage: { prompt_tokens: 'x', completion_tokens: -1 } })).toEqual({
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
    });
  });

  it('ok keeps its tokens and rate version; failed is unknown; refused is a known zero', () => {
    const base = { storeId: 's', feature: 'assistant', model: '@cf/zai-org/glm-5.3' };
    const ok = meterRow({
      ...base,
      outcome: 'ok',
      reply: { usage: { prompt_tokens: 10, completion_tokens: 5 } },
    });
    expect(ok).toMatchObject({ inputTokens: 10, outputTokens: 5, rateVersion: RATE_VERSION });
    expect(ok.neuronsMilli).toBeGreaterThan(0);
    expect(meterRow({ ...base, outcome: 'failed' })).toMatchObject({
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      neuronsMilli: null,
    });
    expect(meterRow({ ...base, outcome: 'refused' })).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      neuronsMilli: 0,
    });
  });
});

describe('source sweep: every Workers AI model call is recorded', () => {
  it('a binding .run( call exists only in the metering wrapper and the assistant guard', () => {
    const callers = sources
      .filter(f => /\b(?:ai|AI)\.run\(/.test(text(f)))
      .map(rel)
      .sort();
    expect(callers).toEqual(
      ['apps/api/src/lib/ai/call-meter.ts', 'apps/api/src/smart-layer/ai-guard.ts'].sort()
    );
  });

  it('the assistant guard records ok, failed and refused calls at its one choke point, under the turn store', () => {
    const g = text(join(SRC, 'smart-layer/ai-guard.ts'));
    for (const outcome of ['ok', 'failed', 'refused'])
      expect(g).toContain(`meterCall(model, '${outcome}'`);
    expect(text(join(SRC, 'smart-layer/adapter.ts'))).toMatch(/d\.meter,\s*d\.storeId/);
  });

  it('the readers and the embedding binding call the model only through meteredAiRun', () => {
    for (const f of [
      'lib/ai/tax-document-reader.ts',
      'lib/ai/instapay-receipt-reader.ts',
      'lib/search/embedding-provider.ts',
    ])
      expect(text(join(SRC, f)), f).toContain('meteredAiRun(');
    expect(
      text(join(SRC, 'lib/ai/instapay-receipt-reader.ts')).match(/meteredAiRun\(/g)
    ).toHaveLength(2);
  });

  it('the Workers AI REST path (local scripts only, never the deployed Worker) is the only unmetered model call', () => {
    const rest = sources.filter(f => /\/ai\/run\//.test(text(f))).map(rel);
    expect(rest).toEqual(['apps/api/src/lib/search/embedding-provider.ts']);
  });

  it('every embedding entry point names whose call it is', () => {
    for (const f of [
      'lib/search/do-index.ts',
      'services/product-index.service.ts',
      'lib/inngest/functions/search-product-index.ts',
      'services/product-search.service.ts',
      'smart-layer/help-index.ts',
    ])
      expect(text(join(SRC, f)), f).toContain('withEmbedMeter(');
  });
});
