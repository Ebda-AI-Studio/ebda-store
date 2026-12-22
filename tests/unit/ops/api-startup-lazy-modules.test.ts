// LAZY-LOAD-COST-STANDARD-1221: the Smart Layer engine (packages/shared/src/smart-layer-kit.ts, ~6 ms of the API Worker's startup CPU) is
// reached only through dynamic imports. The dry-run job runs this guard on the real esbuild metafile; here it is pinned on synthetic ones
// and on the source of the two seams.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { staticStartupProblems } from '../../../scripts/ci/worker-startup-budget.mjs';

const KIT = '../../packages/shared/src/smart-layer-kit.ts';
const imp = (p: string, kind = 'import-statement') => ({ path: p, kind });
const meta = (inputs: Record<string, ReturnType<typeof imp>[]>) => ({
  inputs: Object.fromEntries(Object.entries(inputs).map(([k, imports]) => [k, { imports }])),
});

describe('staticStartupProblems', () => {
  it('a static chain from the entry to the kit fails, and names the chain', () => {
    const p = staticStartupProblems(
      meta({
        'src/worker.ts': [imp('src/cf/cron.ts')],
        'src/cf/cron.ts': [imp('src/smart-layer/help-index.ts')],
        'src/smart-layer/help-index.ts': [imp(KIT)],
        [KIT]: [],
      })
    );
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(
      /src\/worker\.ts -> src\/cf\/cron\.ts -> src\/smart-layer\/help-index\.ts -> \.\.\/\.\.\/packages\/shared\/src\/smart-layer-kit\.ts/
    );
  });
  it('a chain through a dynamic import() passes', () => {
    expect(
      staticStartupProblems(
        meta({
          'src/worker.ts': [imp('src/cf/cron.ts')],
          'src/cf/cron.ts': [imp('src/smart-layer/help-index.ts', 'dynamic-import')],
          'src/smart-layer/help-index.ts': [imp(KIT)],
          [KIT]: [],
        })
      )
    ).toEqual([]);
  });
  it('a kit that the entry cannot reach passes; a missing entry never passes silently', () => {
    expect(staticStartupProblems(meta({ 'src/worker.ts': [], [KIT]: [] }))).toEqual([]);
    expect(staticStartupProblems(meta({ [KIT]: [] }))).toHaveLength(1);
  });
});

describe('the seams stay lazy in source', () => {
  const read = (f: string) => readFileSync(path.resolve(__dirname, '../../../', f), 'utf8');
  it('cf/cron.ts imports help-index and weekly-report dynamically only', () => {
    const src = read('apps/api/src/cf/cron.ts');
    expect(src).not.toMatch(/^import [^;]*smart-layer\/(help-index|weekly-report)/m);
    expect(src).toMatch(/import\('\.\.\/smart-layer\/help-index\.js'\)/);
    expect(src).toMatch(/import\('\.\.\/smart-layer\/weekly-report\.js'\)/);
  });
  it('routes/index.ts mounts the assistant routers through lazyRouter, with no static assistant.routes import', () => {
    const src = read('apps/api/src/routes/index.ts');
    expect(src).not.toMatch(/^import [^;]*\.\/assistant\.routes/m);
    expect(src).toMatch(/lazyRouter\(\(\) => import\('\.\/assistant\.routes\.js'\)/);
  });
});
