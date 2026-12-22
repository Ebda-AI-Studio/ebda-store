/**
 * A finished Workflow instance keeps its input (an order job holds the delivery address, a contact job holds the message)
 * until its retention ends. Without a retention of our own that period is an account setting nobody can see in the repo, so
 * every place that starts an instance must name it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearCfBindings, setCfBindings } from '@api/cf/bindings';
import { startJob, WORKFLOW_RETENTION } from '@api/lib/jobs/start';

const SKIP = new Set(['node_modules', 'dist', '.next', '.open-next', '.wrangler', '.turbo']);

function walk(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    if (SKIP.has(e.name)) return [];
    const p = join(dir, e.name);
    if (e.isDirectory()) return walk(p, keep);
    return keep(e.name) ? [p] : [];
  });
}

/** The `"workflows": [ ... ]` blocks of one wrangler config (comments do not matter for what is read here). */
export function workflowEntries(src: string): string[] {
  const block = src.match(/"workflows"\s*:\s*\[([\s\S]*?)\]/)?.[1] ?? '';
  return block.match(/\{[^{}]*\}/g) ?? [];
}

/** Every start of an instance on `binding` in `src` that does not pass our retention. */
export function startsWithoutRetention(src: string, binding: string): string[] {
  const calls = src
    .split(new RegExp(`\\b${binding}[!?]?\\??\\.(?=create(?:Batch)?\\s*\\()`))
    .slice(1);
  return calls
    .map(c => c.slice(0, c.indexOf(';') === -1 ? undefined : c.indexOf(';')))
    .filter(c => !/\bretention:\s*WORKFLOW_RETENTION\b/.test(c));
}

const configs = walk('apps', n => /^wrangler.*\.(jsonc|json)$/.test(n));
const bindings = configs.flatMap(f =>
  workflowEntries(readFileSync(f, 'utf8')).map(entry => ({
    file: f,
    entry,
    binding: entry.match(/"binding"\s*:\s*"([^"]+)"/)?.[1] ?? '',
  }))
);

describe('every workflow has a retention', () => {
  const create = vi.fn(async (_o: unknown) => ({ id: 'i' }));
  afterEach(() => {
    clearCfBindings();
    create.mockClear();
  });

  it('a started job is kept 7 days after it ends, whether it succeeded or failed', async () => {
    setCfBindings({
      JOBS_WORKFLOW: { create },
      JOBS_QUEUE: { send: async () => undefined },
    } as never);
    const def = {
      id: 'accounting-daily-close',
      options: { id: 'accounting-daily-close' },
      handler: async () => undefined,
    };
    await startJob(def as never, { id: 'e1', name: 'x/y' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatchObject({
      retention: { successRetention: '7 days', errorRetention: '7 days' },
    });
    expect(WORKFLOW_RETENTION).toEqual({ successRetention: '7 days', errorRetention: '7 days' });
  });

  it('finds the workflow we have (the guard below is not reading nothing)', () => {
    expect(bindings.map(b => b.binding)).toContain('JOBS_WORKFLOW');
    expect(bindings.every(b => b.binding !== '')).toBe(true);
  });

  it('no source file starts an instance without it', () => {
    const files = walk('apps', n => /\.(ts|tsx|mts|js|mjs)$/.test(n)).filter(f =>
      /^apps\/[^/]+\/src\//.test(f)
    );
    let starts = 0;
    const bad: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const { binding } of bindings) {
        if (!src.includes(binding)) continue;
        starts += src.match(new RegExp(`\\b${binding}[!?]?\\??\\.create`, 'g'))?.length ?? 0;
        if (startsWithoutRetention(src, binding).length) bad.push(f);
      }
    }
    expect(starts).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });

  it('no config starts instances by itself: a schedule would skip the retention set in code', () => {
    expect(bindings.filter(b => /"schedules"/.test(b.entry)).map(b => b.file)).toEqual([]);
  });

  it('the guard goes red on a start without a retention', () => {
    expect(
      startsWithoutRetention('await b.NEW_FLOW.create({ id, params });', 'NEW_FLOW')
    ).toHaveLength(1);
    expect(
      startsWithoutRetention('await b.NEW_FLOW!.createBatch([{ id }]);', 'NEW_FLOW')
    ).toHaveLength(1);
    expect(
      startsWithoutRetention(
        'await b.NEW_FLOW.create({ id, params, retention: WORKFLOW_RETENTION });',
        'NEW_FLOW'
      )
    ).toEqual([]);
    expect(
      workflowEntries('"workflows": [{ "name": "a", "binding": "A" }, { "binding": "B" }],')
    ).toHaveLength(2);
  });
});
