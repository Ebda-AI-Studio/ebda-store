/**
 * API-NODE-LOAD-1 wiring: the built-Node-API load check must actually run on the pull request that can break it.
 * (The static guard is tests/unit/api-node-build-imports.test.ts; the real load is scripts/ci/api-node-load.mjs.)
 */
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parse } from 'yaml';
// @ts-expect-error plain .mjs script, no types
import { apiNodeLoadNeeded, classify } from '../../scripts/ci-affected.mjs';
// @ts-expect-error plain .mjs script, no types
import { select, ALWAYS_WITH } from '../../scripts/ci/pr-unit-select.mjs';
// @ts-expect-error plain .mjs script, no types
import { relativeRequires, loadAll, entryTargets } from '../../scripts/ci/api-node-load.mjs';

const ROOT = path.resolve(__dirname, '../..');
const ci = parse(fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8'));

describe('trigger: api_node_load', () => {
  it('fires for the API, its bundled packages and the check itself; not for other apps or docs', () => {
    for (const f of [
      'apps/api/src/lib/accounting/refund-journal-repair.ts',
      'apps/api/wrangler.jsonc',
      'packages/shared/src/index.ts',
      'packages/database/prisma/schema.prisma',
      'package-lock.json',
      'scripts/ci/api-node-load.mjs',
      'scripts/ci/api-node-imports.mjs',
      'scripts/ci-affected.mjs',
      '.github/workflows/ci.yml',
    ])
      expect(apiNodeLoadNeeded([f]), f).toBe(true);
    for (const f of [
      'apps/web/src/a.ts',
      'apps/admin/src/a.tsx',
      'docs/README.md',
      'tests/unit/x.test.ts',
    ])
      expect(apiNodeLoadNeeded([f]), f).toBe(false);
  });
  it('the typecheck job runs its step for exactly that output (even when no tsconfig is affected)', () => {
    const job = ci.jobs.typecheck;
    expect(String(job.if)).toContain("needs.changes.outputs.api_node_load == 'true'");
    const step = job.steps.find((s: { name?: string }) =>
      s.name?.startsWith('Built Node API loads')
    );
    expect(step.if).toBe("needs.changes.outputs.api_node_load == 'true'");
    expect(step.run).toContain('npm run build -w apps/api');
    expect(step.run).toContain('node scripts/ci/api-node-load.mjs');
    expect(ci.jobs.changes.outputs.api_node_load).toContain('steps.affected.outputs.api_node_load');
  });
  it('classify() of an api-only change still yields the api tsconfig (unchanged)', () => {
    const ws = [
      {
        dir: 'apps/api',
        name: '@ebda/api',
        deps: [],
        hasLint: true,
        hasTsconfig: true,
        hasWrangler: true,
      },
    ];
    expect(classify(['apps/api/src/a.ts'], ws).typecheck).toContain('apps/api/tsconfig.json');
  });
});

describe('PR unit lane selects the static guard for any apps/api/src change', () => {
  const noRefs = () => [] as string[];
  const scope = { roots: ['tests/unit'], excludes: [] };
  it('a lone lib file change (nothing imports or names it from the guard) still selects it', () => {
    const r = select(
      ['apps/api/src/lib/accounting/refund-journal-repair.ts'],
      noRefs,
      scope as never
    );
    expect(r.mode).toBe('related');
    expect(r.files).toContain('tests/unit/api-node-build-imports.test.ts');
  });
  it('every rule points at a real test file', () => {
    for (const a of ALWAYS_WITH) expect(fs.existsSync(path.join(ROOT, a.test)), a.test).toBe(true);
  });
  it('a change outside the API does not add it', () => {
    const r = select(['apps/web/src/lib/a.ts'], noRefs, scope as never);
    expect(r.files).not.toContain('tests/unit/api-node-build-imports.test.ts');
  });
});

describe('api-node-load.mjs on a fixture dist (no build)', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));
  function dist(files: Record<string, string>) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'api-node-load-'));
    dirs.push(d);
    for (const [n, t] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(d, n)), { recursive: true });
      fs.writeFileSync(path.join(d, n), t);
    }
    return d;
  }
  it('relativeRequires reads only module-level relative require() calls, in order', () => {
    expect(
      relativeRequires(
        `require("./tracing");\nconst a = require("http");\nconst b = __importDefault(require("./lib/logger"));\nrequire("./tracing");`
      )
    ).toEqual(['./tracing', './lib/logger']);
  });
  it('is green on a loadable tree and names the module that cannot load (the #1234 failure)', () => {
    const good = dist({
      'index.js': `require("./app");`,
      'app.js': `require("./routes/a.routes");\nmodule.exports = {};`,
      'routes/a.routes.js': `module.exports = {};`,
      'routes/__tests__/a.test.js': `require("vitest");`,
    });
    const g = entryTargets(good);
    expect(g.routes.map((r: string) => path.relative(good, r))).toEqual([
      path.join('routes', 'a.routes.js'),
    ]);
    expect(
      loadAll([...g.fromIndex, ...g.routes], createRequire(path.join(good, 'index.js')))
    ).toEqual([]);

    const bad = dist({
      'index.js': `require("./app");`,
      'app.js': `require("./routes/a.routes");`,
      'routes/a.routes.js': `require("../lib/repair");`,
      'lib/repair.js': `const repo_1 = require("@ebda-src/repo");\nexports.x = repo_1.X;`,
    });
    const b = entryTargets(bad);
    const fails = loadAll([...b.fromIndex, ...b.routes], createRequire(path.join(bad, 'index.js')));
    expect(fails.length).toBeGreaterThan(0);
    expect(fails[0].code).toBe('MODULE_NOT_FOUND');
    expect(fails[0].first).toContain('@ebda-src/repo');
    expect(fails[0].by).toBe(path.join(fs.realpathSync(bad), 'lib', 'repair.js'));
  });
  it('a syntax error in a module is a failure too', () => {
    const d = dist({ 'index.js': `require("./app");`, 'app.js': `const = ;` });
    const t = entryTargets(d);
    const fails = loadAll(t.fromIndex, createRequire(path.join(d, 'index.js')));
    expect(fails.map((f: { code: string }) => f.code)).toEqual(['SyntaxError']);
  });
});
