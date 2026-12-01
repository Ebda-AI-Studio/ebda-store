/**
 * scripts/ci/esbuild-utf8.cjs: the storefront/admin Worker bundles print Arabic as UTF-8, not \uXXXX (Ruling WEB-BUDGET-RAISE-1
 * follow-up: ~550 KB of the web bundle was escapes). Proves, on the production runtime (workerd via miniflare), that:
 *   - without the preload, esbuild and wrangler's own bundler escape the text (the premise: this test fails if the premise changes);
 *   - with it, the bundle holds the raw characters, and a Worker built from it returns the text BYTE-EXACT (UTF-8 round trip),
 *     including an astral character, a lone-surrogate-free emoji pair, U+2028/2029 and RTL/zero-width marks.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';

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
  const mf = new Miniflare({ modules: true, script, compatibilityDate: '2025-08-16' });
  try {
    const res = await mf.dispatchFetch('http://probe.local/');
    return new Uint8Array(await res.arrayBuffer());
  } finally {
    await mf.dispose();
  }
}

describe('esbuild-utf8 preload', () => {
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
