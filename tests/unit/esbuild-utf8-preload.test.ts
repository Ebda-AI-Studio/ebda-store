/**
 * scripts/ci/esbuild-utf8.cjs: the storefront/admin Worker bundles print Arabic as UTF-8, not \uXXXX (Ruling WEB-BUDGET-RAISE-1
 * follow-up: ~550 KB of the web bundle was escapes). Proves, on the production runtime (workerd via miniflare), that:
 *   - without the preload, esbuild and wrangler's own bundler escape the text (the premise: this test fails if the premise changes);
 *   - with it, the bundle holds the raw characters, and a Worker built from it returns the text BYTE-EXACT (UTF-8 round trip),
 *     including an astral character, a lone-surrogate-free emoji pair, U+2028/2029 and RTL/zero-width marks.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { MAX_ARABIC_ESCAPES, utf8EscapeProblems } from '../../scripts/ci/assert-utf8-bundle.mjs';

const ROOT = path.resolve(__dirname, '../..');
const PRELOAD = path.join(ROOT, 'scripts/ci/esbuild-utf8.cjs');
const TEXT = 'ملفات تعريف الارتباط: سنة واحدة ‏​   😀 é';
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'utf8-preload-'));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })));

const ENTRY = `export default { fetch() { return new Response(${JSON.stringify(TEXT)}, { headers: { 'content-type': 'text/plain; charset=utf-8' } }); } };\n`;

function esbuildBundle(withPreload: boolean): string {
  const dir = tmp();
  writeFileSync(path.join(dir, 'entry.mjs'), ENTRY);
  const script = `const { build } = require('esbuild'); build({ entryPoints: ['entry.mjs'], bundle: true, format: 'esm', outfile: 'out.mjs' }).catch(e => { console.error(e); process.exit(1); });`;
  execFileSync(process.execPath, [...(withPreload ? ['--require', PRELOAD] : []), '-e', script], {
    cwd: dir,
    env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') },
  });
  return readFileSync(path.join(dir, 'out.mjs'), 'utf8');
}

function wranglerBundle(withPreload: boolean): string {
  const dir = tmp();
  writeFileSync(path.join(dir, 'entry.mjs'), ENTRY);
  writeFileSync(
    path.join(dir, 'wrangler.jsonc'),
    '{ "name": "utf8-probe", "main": "entry.mjs", "compatibility_date": "2025-08-16" }'
  );
  const nodeOptions = [process.env.NODE_OPTIONS, withPreload ? `--require ${PRELOAD}` : '']
    .filter(Boolean)
    .join(' ');
  execFileSync(
    path.join(ROOT, 'node_modules/.bin/wrangler'),
    ['deploy', '--dry-run', '--outdir', path.join(dir, 'out')],
    { cwd: dir, env: { ...process.env, NODE_OPTIONS: nodeOptions }, stdio: 'pipe' }
  );
  const out = path.join(dir, 'out');
  const file = readdirSync(out).find(f => f.endsWith('.js') || f.endsWith('.mjs'));
  return readFileSync(path.join(out, file as string), 'utf8');
}

async function serve(script: string): Promise<Uint8Array> {
  // Miniflare 5 takes a new options shape; its own converter keeps this one-worker form.
  const mf = new Miniflare(
    convertV4MiniflareOptions({ modules: true, script, compatibilityDate: '2025-08-16' })
  );
  try {
    const res = await mf.dispatchFetch('http://probe.local/');
    return new Uint8Array(await res.arrayBuffer());
  } finally {
    await mf.dispose();
  }
}

/** OpenNext imports esbuild with ESM `import`; Node 22 (CI) does not route that through Module._load, Node 26 does. */
function esmImportBundle(withPreload: boolean): string {
  const script = `import { build } from 'esbuild'; const r = await build({ stdin: { contents: 'export const a = "سنة";' }, write: false, format: 'esm' }); process.stdout.write(r.outputFiles[0].text);`;
  return execFileSync(
    process.execPath,
    [...(withPreload ? ['--require', PRELOAD] : []), '--input-type=module', '-e', script],
    { cwd: ROOT, encoding: 'utf8' }
  );
}

describe('esbuild-utf8 preload', () => {
  it('ESM `import { build } from "esbuild"` (the OpenNext pass) is covered on this Node too', () => {
    expect(esmImportBundle(false)).toContain('\\u0633');
    const out = esmImportBundle(true);
    expect(out).toContain('سنة');
    expect(out).not.toContain('\\u0633');
  }, 60_000);

  it('premise: plain esbuild and wrangler escape Arabic to \\uXXXX', () => {
    expect(esbuildBundle(false)).toContain('\\u0645');
    expect(wranglerBundle(false)).toContain('\\u0645');
  }, 60_000);

  it('esbuild with the preload keeps the raw characters', () => {
    const out = esbuildBundle(true);
    expect(out).toContain('ملفات تعريف الارتباط');
    expect(out).not.toMatch(/\\u0645/);
  }, 60_000);

  it('wrangler (its own bundler) with the preload keeps the raw characters and workerd returns the exact UTF-8 bytes', async () => {
    const out = wranglerBundle(true);
    expect(out).toContain('ملفات تعريف الارتباط');
    expect(out).not.toMatch(/\\u0645/);
    const bytes = await serve(out);
    expect(Buffer.from(bytes).equals(Buffer.from(TEXT, 'utf8'))).toBe(true);
  }, 120_000);

  it('the escaped (default) bundle serves the same bytes: the preload changes size, never output', async () => {
    const bytes = await serve(esbuildBundle(false));
    expect(Buffer.from(bytes).equals(Buffer.from(TEXT, 'utf8'))).toBe(true);
  }, 60_000);
});

/** A fake `esbuild` package in a temp node_modules, loaded by a child node with the preload: returns the child's stderr + status. */
function loadFake(entry: string): { status: number | null; stderr: string } {
  const dir = tmp();
  const pkg = path.join(dir, 'node_modules/esbuild/lib');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(path.join(pkg, 'main.js'), entry);
  writeFileSync(
    path.join(dir, 'node_modules/esbuild/package.json'),
    '{"name":"esbuild","main":"lib/main.js"}'
  );
  try {
    execFileSync(process.execPath, ['--require', PRELOAD, '-e', "require('esbuild')"], {
      cwd: dir,
      stdio: 'pipe',
    });
    return { status: 0, stderr: '' };
  } catch (e) {
    const err = e as { status: number | null; stderr: Buffer };
    return { status: err.status, stderr: String(err.stderr) };
  }
}
const fn = 'function () { return { code: "" } }';

describe('esbuild-utf8 preload fails closed', () => {
  it('throws when esbuild loses an API function (shape drift), never a silent no-op', () => {
    const r = loadFake(
      `module.exports = { version: '0.28.2', build: ${fn}, buildSync: ${fn}, context: ${fn}, transform: ${fn} };`
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/no transformSync\(\)/);
  });
  it('throws on an esbuild minor it was not verified against', () => {
    const r = loadFake(
      `const f = ${fn}; module.exports = { version: '0.99.0', build: f, buildSync: f, context: f, transform: f, transformSync: f };`
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/not a version this was verified against/);
  });
  it('throws when esbuild ignores charset (the option stopped working)', () => {
    const r = loadFake(
      `const f = ${fn}; module.exports = { version: '0.28.2', build: f, buildSync: f, context: f, transform: f, transformSync: () => ({ code: 'x = "\\\\u0633"' }) };`
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/ignored charset/);
  });
  it('accepts every esbuild version the lockfile pulls in (a new minor must be re-verified)', () => {
    const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'))
      .packages as Record<string, { version?: string }>;
    const versions = Object.entries(lock)
      .filter(([k]) => /(^|\/)node_modules\/esbuild$/.test(k))
      .map(([k, v]) => `${k}@${v.version}`);
    expect(versions.length).toBeGreaterThan(0);
    for (const v of versions) expect(v, 'unverified esbuild minor').toMatch(/@0\.(25|27|28)\./);
  });
});

describe('assert-utf8-bundle (the post-build guard)', () => {
  it('passes a UTF-8 bundle and fails the escaped one (the bundle built without the preload)', () => {
    expect(utf8EscapeProblems(esbuildBundle(true), 'with-preload', 1)).toEqual([]);
    const escaped = utf8EscapeProblems(esbuildBundle(false), 'no-preload', 1);
    expect(escaped).toHaveLength(1);
    expect(escaped[0]).toMatch(/esbuild-utf8 preload not applied/);
  }, 60_000);
  it('the limit is far below the ~110,000 escapes of an unpatched web bundle and above the ~150 that remain', () => {
    expect(MAX_ARABIC_ESCAPES).toBeLessThan(110_000);
    expect(MAX_ARABIC_ESCAPES).toBeGreaterThan(500);
  });
  it('cf-build.sh and the budget script call the guard for web + admin', () => {
    const build = readFileSync(path.join(ROOT, 'scripts/cf-build.sh'), 'utf8');
    expect(build).toContain('assert-utf8-bundle.mjs');
    expect(build).toContain('esbuild-utf8.cjs');
    const budget = readFileSync(path.join(ROOT, 'scripts/ci/worker-startup-budget.mjs'), 'utf8');
    expect(budget).toContain('utf8EscapeProblems');
    expect(budget).toContain('esbuild-utf8.cjs');
    for (const wf of ['cf-web-deploy.yml', 'cf-admin-deploy.yml', 'cf-api-deploy.yml', 'ci.yml'])
      expect(readFileSync(path.join(ROOT, '.github/workflows', wf), 'utf8'), wf).toContain(
        'scripts/ci/esbuild-utf8.cjs'
      );
  });
  it('the API Worker is built with the preload everywhere it is built: CI dry-run, budget, boot smoke, deploy', () => {
    const read = (p: string) => readFileSync(path.join(ROOT, p), 'utf8');
    // one build setting: what CI measures and boots is what the deploy ships
    expect(read('.github/workflows/ci.yml')).toMatch(
      /matrix\.app }}" = api \]; then export NODE_OPTIONS=.*esbuild-utf8\.cjs/
    );
    expect(read('.github/workflows/cf-api-deploy.yml')).toMatch(
      /NODE_OPTIONS=.*esbuild-utf8\.cjs"[^\n]*\n\s+npx wrangler deploy/
    );
    expect(read('scripts/ci/workerd-smoke.mjs')).toContain('scripts/ci/esbuild-utf8.cjs');
    expect(read('scripts/ci/worker-startup-budget.mjs')).toContain("APP_NAME !== 'api'");
  });
});
