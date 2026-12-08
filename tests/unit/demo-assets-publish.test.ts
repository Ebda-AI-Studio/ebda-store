/**
 * Ruling DEMO-REGEN-1: content-hashed, add-only publish of the five demo stores' media. Pins the manifest (stable hash, changed
 * bytes -> new name, committed manifest current), reference resolution (seeds read the manifest), the publish guard (only
 * demo/<store>/<name>.<hash8>.<ext> keys, never an overwrite), the dry-run output, and the workflow shape.
 */
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, symlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DEMO_STORES,
  buildManifest,
  hashedName,
  loadManifest,
  logicalName,
  resolveAsset,
  serialise,
} from '../../scripts/storedemo/demo-assets-manifest.mjs';
import {
  KEY_RE,
  planPublish,
  publish,
  remoteState,
  verifyOne,
  bustUrl,
  wranglerGet,
  wranglerBin,
  wranglerPut,
} from '../../scripts/storedemo/publish-demo-assets.mjs';
import { assetsFor, DEMO_SLUGS } from '../../scripts/storedemo/seed-home-do.mjs';
import { seedImages } from '../../scripts/storedemo/seed-home-do-lib.mjs';
import { TEMPLATE_SPECS } from '../../scripts/storedemo/seed.mjs';

const ROOT = path.resolve(__dirname, '../..');

function tmpScripts(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'demo-assets-'));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

describe('manifest', () => {
  it('hash is stable for the same bytes and changes with the bytes', () => {
    const a = hashedName('ring.webp', Buffer.from('one'));
    expect(hashedName('ring.webp', Buffer.from('one'))).toBe(a);
    expect(hashedName('ring.webp', Buffer.from('two'))).not.toBe(a);
    expect(a).toMatch(/^ring\.[0-9a-f]{8}\.webp$/);
    expect(() => hashedName('ring.png', Buffer.from('x'))).toThrow();
  });
  it('a changed file gets a new published name, an unchanged one keeps its name', () => {
    const d = tmpScripts({ 'qamar-demo/assets/a.webp': 'AAA', 'qamar-demo/assets/b.webp': 'BBB' });
    const before = buildManifest(d).assets;
    writeFileSync(path.join(d, 'qamar-demo/assets/a.webp'), 'AAA2');
    const after = buildManifest(d).assets;
    expect(after['qamar/a.webp'].file).not.toBe(before['qamar/a.webp'].file);
    expect(after['qamar/b.webp'].file).toBe(before['qamar/b.webp'].file);
    rmSync(d, { recursive: true });
  });
  it('the COMMITTED manifest matches the committed assets (regenerate with --write)', () => {
    expect(serialise(buildManifest())).toBe(
      readFileSync(path.join(ROOT, 'scripts/storedemo/demo-assets.manifest.json'), 'utf8')
    );
  });
  it('logicalName maps hashed and plain names to the committed name', () => {
    expect(logicalName('linen-abaya-1.ab12cd34.webp')).toBe('linen-abaya-1.webp');
    expect(logicalName('linen-abaya-1.webp')).toBe('linen-abaya-1.webp');
    expect(logicalName('hero-1080.mp4')).toBe('hero-1080.mp4');
  });
});

describe('reference resolution', () => {
  const m = loadManifest();
  it('resolves a committed name and throws on an unknown one', () => {
    expect(resolveAsset(m, 'dahab', 'gold-bar.webp')).toMatch(/^gold-bar\.[0-9a-f]{8}\.webp$/);
    expect(() => resolveAsset(m, 'dahab', 'nope.webp')).toThrow(/not in the manifest/);
  });
  it.each(Object.values(TEMPLATE_SPECS).map(s => [s.template, s] as const))(
    '%s: every photo the home builder names resolves through the manifest',
    (_t, spec) => {
      const a = assetsFor(spec, {});
      const names: string[] = [];
      const img = (f: string) => (names.push(f), a.img(f));
      spec.buildHome(
        { sections: [], sectionGroups: { header: [], footer: [] } },
        {
          img,
          video: a.video,
          videoMobile: a.videoMobile,
          productIdBySlug: new Map(
            (spec.products as Array<{ slug: string }>).map(p => [p.slug, `id-${p.slug}`])
          ),
        }
      );
      expect(names.length).toBeGreaterThan(0);
      for (const n of names)
        expect(a.img(n)).toMatch(
          new RegExp(`^${spec.prodAssetBase}/.+\\.[0-9a-f]{8}\\.(webp|mp4)$`)
        );
    }
  );
  it('a local asset-base override keeps plain names', () => {
    const a = assetsFor(TEMPLATE_SPECS.qamar, { QAMAR_DEMO_ASSET_BASE: 'http://localhost:9000' });
    expect(a.img('x.webp')).toBe('http://localhost:9000/x.webp');
  });
  it('every catalogue photo a demo catalogue names is committed', async () => {
    for (const spec of Object.values(TEMPLATE_SPECS)) {
      for (const p of spec.products as Array<{ images: string[] }>)
        for (const f of p.images) expect(() => resolveAsset(m, spec.template, f)).not.toThrow();
    }
  });
});

const BIN = () => '/repo/node_modules/.bin/wrangler';

describe('publish guard (add-only, demo keys only)', () => {
  const entry = {
    key: 'demo/qamar/a.12345678.webp',
    bytes: 3,
    type: 'image/webp',
    file: '/x',
    store: 'qamar',
    name: 'a.webp',
  };
  const sha = (t: string) => createHash('sha256').update(t).digest('hex');
  const withSha = { ...entry, sha256: sha('AAA') };
  it('key shape: only the five demo prefixes with a hash', () => {
    for (const bad of [
      'demo/qamar/a.webp',
      'demo/other/a.12345678.webp',
      'products/a.12345678.webp',
      'demo/qamar/../x.12345678.webp',
      'demo/qamar/a.12345678.png',
    ])
      expect(KEY_RE.test(bad), bad).toBe(false);
    expect(KEY_RE.test(entry.key)).toBe(true);
    expect(DEMO_STORES).toHaveLength(5);
  });
  it('planPublish refuses a manifest entry outside the key shape', () => {
    expect(() => planPublish({ assets: { 'qamar/a.webp': { file: 'a.webp', bytes: 1 } } })).toThrow(
      /refused/
    );
    expect(() =>
      planPublish({ assets: { 'evil/a.webp': { file: 'a.12345678.webp', bytes: 1 } } })
    ).toThrow(/refused/);
  });
  it('existence is judged against R2 by body sha256: same content present, other content aborts, no key missing', async () => {
    expect(await remoteState(withSha as never, async () => Buffer.from('AAA'))).toBe('present');
    expect(await remoteState(withSha as never, async () => null)).toBe('missing');
    await expect(remoteState(withSha as never, async () => Buffer.from('AAB'))).rejects.toThrow(
      /different content.*never overwritten/
    );
  });
  it('the public host is never used for the existence check (a cached 404 cannot poison it)', () => {
    const src = readFileSync(path.join(ROOT, 'scripts/storedemo/publish-demo-assets.mjs'), 'utf8');
    expect(src).not.toMatch(/method: 'HEAD'/);
    expect(src).toMatch(/r2', 'object', 'get'/);
  });
  it('wranglerGet: null for a missing key, throws on any other failure, refuses a key outside demo/', () => {
    const miss = vi.fn(() => ({
      status: 1,
      stderr: 'The specified key does not exist. [code: 10007]',
      stdout: '',
    }));
    expect(wranglerGet('demo/qamar/a.12345678.webp', miss as never, BIN)).toBeNull();
    const boom = vi.fn(() => ({ status: 1, stderr: 'authentication error', stdout: '' }));
    expect(() => wranglerGet('demo/qamar/a.12345678.webp', boom as never, BIN)).toThrow(
      /get demo.*failed/
    );
    expect(() => wranglerGet('products/a.12345678.webp', miss as never, BIN)).toThrow(/refused/);
  });
  it('verify uses a cache-busting URL and compares the BODY sha256 (same length, other bytes fails)', async () => {
    const seen: string[] = [];
    const ok = (async (u: string) => (
      seen.push(u),
      new Response('AAA', { status: 200, headers: { 'content-type': 'image/webp' } })
    )) as typeof fetch;
    await verifyOne(withSha as never, ok);
    expect(seen[0]).toMatch(
      /^https:\/\/media\.ebda\.app\/demo\/qamar\/a\.12345678\.webp\?v=[0-9a-f]{12}-\d+$/
    );
    expect(bustUrl(withSha as never, 1)).not.toBe(bustUrl(withSha as never, 2));
    const swapped = (async () =>
      new Response('AAB', {
        status: 200,
        headers: { 'content-type': 'image/webp' },
      })) as typeof fetch;
    await expect(verifyOne(withSha as never, swapped)).rejects.toThrow(/body differs/);
  });
  it('wranglerPut refuses a key outside demo/ and sends immutable cache headers for a real one', () => {
    const run = vi.fn(() => ({ status: 0, stderr: '' }));
    expect(() =>
      wranglerPut({ ...entry, key: 'products/x.12345678.webp' } as never, run as never, BIN)
    ).toThrow(/refused/);
    wranglerPut(entry as never, run as never, BIN);
    const args = (run.mock.calls[0] as unknown[])[1] as string[];
    expect(args).toContain('--cache-control');
    expect(args.join(' ')).toContain('immutable');
    expect(args.join(' ')).toContain('ebda-media/demo/qamar/a.12345678.webp');
    expect(args).not.toContain('delete');
  });
  it('dry run then apply with a 4 h cached public 404: the dry run is read-only, apply uploads the missing and verifies every URL by body hash', async () => {
    const d = tmpScripts({ 'qamar-demo/assets/a.webp': 'AAA', 'qamar-demo/assets/b.webp': 'BBB' });
    const manifest = buildManifest(d);
    const keyA = `demo/qamar/${manifest.assets['qamar/a.webp'].file}`;
    const r2 = new Map<string, Buffer>([[keyA, Buffer.from('AAA')]]); // a is in R2, b is not
    // A public host that caches a 404 for every exact URL it has answered 404 once (media.ebda.app: max-age 14400).
    const cached404 = new Set<string>();
    const fetchImpl = (async (url: string) => {
      const base = url.split('?')[0].replace('https://media.ebda.app/', '');
      if (cached404.has(url)) return new Response(null, { status: 404 });
      const body = r2.get(base);
      if (!body) return (cached404.add(url), new Response(null, { status: 404 }));
      return new Response(body, { status: 200, headers: { 'content-type': 'image/webp' } });
    }) as typeof fetch;
    const get = vi.fn(async (k: string) => r2.get(k) ?? null);
    const put = vi.fn(
      (e: { key: string; file: string }) => void r2.set(e.key, readFileSync(e.file))
    );
    const lines: string[] = [];
    const dry = await publish(manifest, {
      apply: false,
      get,
      fetchImpl,
      put,
      scriptsDir: d,
      log: l => lines.push(l),
    });
    expect(dry).toMatchObject({ uploaded: 0, planned: 1 });
    expect(put).not.toHaveBeenCalled();
    expect(cached404.size).toBe(0); // the dry run never touched the public host
    expect(lines[0]).toContain('DRY RUN: 2 demo assets, 1 already published, 1 to upload');
    expect(lines.join('\n')).toContain('would put demo/qamar/b.');
    for (const attempt of [1, 2]) {
      // a re-run inside the cache window must work too
      const run = await publish(manifest, {
        apply: true,
        get,
        fetchImpl,
        put,
        scriptsDir: d,
        log: () => {},
      });
      expect(run).toMatchObject({ verified: 2 });
      expect(run.uploaded).toBe(attempt === 1 ? 1 : 0);
    }
    expect(put).toHaveBeenCalledTimes(1);
    rmSync(d, { recursive: true });
  });
  it('a symlink in an asset folder is refused by the manifest', () => {
    const d = tmpScripts({ 'qamar-demo/assets/a.webp': 'AAA', 'outside.webp': 'SECRET' });
    symlinkSync(path.join(d, 'outside.webp'), path.join(d, 'qamar-demo/assets/b.webp'));
    expect(() => buildManifest(d)).toThrow(/not a regular file/);
    rmSync(d, { recursive: true });
  });
});

describe('demo-stores-only guard on the repoint', () => {
  const spec = { slug: 'real-merchant', template: 'qamar' };
  it('refuses a slug that is not one of the five demo stores, before any request', async () => {
    const http = vi.fn();
    await expect(
      seedImages(spec, {
        http,
        apply: true,
        base: 'b',
        resolve: (n: string) => n,
        logicalName,
        demoSlugs: DEMO_SLUGS,
      })
    ).rejects.toThrow(/not a demo store/);
    expect(http).not.toHaveBeenCalled();
    expect(DEMO_SLUGS.size).toBe(5);
  });
  it('dry run prints the diff and writes nothing; apply writes then reads back', async () => {
    const base = 'https://media.ebda.app/demo/dahab';
    const m = loadManifest();
    const resolve = (n: string) => resolveAsset(m, 'dahab', n);
    const rows = [{ kind: 'productImage', id: 'i1', url: `${base}/gold-bar.webp` }];
    const http = vi.fn(
      async (method: string, _p: string, body?: { updates: Array<{ id: string; to: string }> }) => {
        if (method === 'PUT') rows[0].url = body!.updates[0].to;
        return { template: 'dahab', rows: rows.map(r => ({ ...r })) };
      }
    );
    const dry = await seedImages(TEMPLATE_SPECS.dahab, {
      http,
      apply: false,
      base,
      resolve,
      logicalName,
      demoSlugs: DEMO_SLUGS,
    });
    expect(dry.status).toBe('would-change');
    expect(http.mock.calls.some(c => c[0] === 'PUT')).toBe(false);
    const done = await seedImages(TEMPLATE_SPECS.dahab, {
      http,
      apply: true,
      base,
      resolve,
      logicalName,
      demoSlugs: DEMO_SLUGS,
    });
    expect(done.status).toBe('updated');
    expect(rows[0].url).toBe(`${base}/${resolve('gold-bar.webp')}`);
    const again = await seedImages(TEMPLATE_SPECS.dahab, {
      http,
      apply: true,
      base,
      resolve,
      logicalName,
      demoSlugs: DEMO_SLUGS,
    });
    expect(again.status).toBe('unchanged');
  });
});

describe('seedImages: a row naming a file outside the manifest', () => {
  it('is reported as unmapped in the dry run and does not block the other rows', async () => {
    const base = 'https://media.ebda.app/demo/dahab';
    const rows = [
      { kind: 'productImage', id: 'i1', url: `${base}/gold-bar.webp` },
      { kind: 'productImage', id: 'i2', url: `${base}/ghost.webp` },
    ];
    const http = vi.fn(async () => ({ rows }));
    const m = loadManifest();
    const r = await seedImages(TEMPLATE_SPECS.dahab, {
      http,
      apply: false,
      base,
      resolve: (n: string) => resolveAsset(m, 'dahab', n),
      logicalName,
      demoSlugs: DEMO_SLUGS,
    });
    expect(r.status).toBe('would-change');
    expect(r.updates).toHaveLength(1);
    expect(r.line).toContain('unmapped (left unchanged): ghost.webp');
  });
});

describe('workflow', () => {
  const wf = readFileSync(path.join(ROOT, '.github/workflows/cf-demo-assets-publish.yml'), 'utf8');
  it('is add-only: no delete, no direct bucket verbs beyond the publish script', () => {
    expect(wf).not.toMatch(/object delete|r2 bucket|rclone|aws s3/);
  });
  it('pins every action by full SHA, runs in production with a concurrency group and timeouts', () => {
    for (const m of wf.matchAll(/uses: (\S+)@(\S+)/g)) expect(m[2]).toMatch(/^[0-9a-f]{40}$/);
    expect(wf).toContain('environment: production');
    for (const block of wf.split(/^ {6}- uses: actions\/checkout/m).slice(1))
      expect(block.split('\n').slice(0, 4).join('\n')).toContain('persist-credentials: false');
    expect(wf).toContain('group: ebda-demo-assets-production');
    expect(wf).toMatch(/paths:\n(\s+- '.*\n)*\s+- 'scripts\/\*-demo\/assets\/\*\*'/);
  });
  it('installs the pinned wrangler BEFORE the dry run (unconditionally) and no script can fetch one with npx', () => {
    const publish = wf.split(/^ {2}publish:\n/m)[1].split(/^ {2}repoint-dry:\n/m)[0];
    const install = publish.indexOf('npm ci --ignore-scripts');
    const dry = publish.indexOf('publish-demo-assets.mjs\n');
    expect(install).toBeGreaterThan(-1);
    expect(dry).toBeGreaterThan(install);
    expect(publish.slice(publish.lastIndexOf('- name:', install), install)).not.toMatch(/\bif:/);
    const src = readFileSync(path.join(ROOT, 'scripts/storedemo/publish-demo-assets.mjs'), 'utf8');
    expect(src).not.toMatch(/['"]npx['"]/);
    expect(src).toContain('node_modules');
    expect(() => wranglerBin(() => false)).toThrow(/pinned wrangler not found.*never uses npx/);
  });
  it('every multi-line run block starts with set -euo pipefail', () => {
    for (const f of ['cf-demo-assets-publish.yml', 'cf-demo-masters-generate.yml']) {
      const text = readFileSync(path.join(ROOT, '.github/workflows', f), 'utf8');
      const blocks = [...text.matchAll(/^ +run: \|\n( +)(.*)\n/gm)];
      expect(blocks.length).toBeGreaterThan(2);
      for (const b of blocks) expect(b[2], f).toBe('set -euo pipefail');
    }
  });
  it('the repoint dry run is SKIPPED with a notice (exit 0) when DEMO_SEED_TOKEN is absent, and fails for real otherwise', () => {
    const dry = wf.split(/^ {2}repoint-dry:\n/m)[1].split(/^ {2}repoint-apply:\n/m)[0];
    expect(dry).toContain('::notice::DEMO_SEED_TOKEN is not set');
    expect(dry).not.toMatch(/::error::secret DEMO_SEED_TOKEN/);
    expect(dry.match(/steps\.tok\.outputs\.have == 'true'/g)).toHaveLength(2);
    expect(dry).toContain('|| { cat "$RUNNER_TEMP/repoint-dry.txt"; exit 1; }');
    expect(dry).not.toMatch(/\| tee/);
  });
  it('the media publish may run on push, but the repoint APPLY only from a dispatch with apply=true in its own environment', () => {
    expect(wf).toContain("APPLY: ${{ github.event_name == 'push' || inputs.apply == true }}");
    const jobs = wf.split(/^jobs:\n/m)[1];
    const dry = jobs.split(/^ {2}repoint-dry:\n/m)[1].split(/^ {2}repoint-apply:\n/m)[0];
    const apply = jobs.split(/^ {2}repoint-apply:\n/m)[1].split(/^ {2}notify-failure:\n/m)[0];
    expect(dry).not.toContain('--apply');
    expect(dry).toContain('GITHUB_STEP_SUMMARY');
    expect(apply).toContain("github.event_name == 'workflow_dispatch' && inputs.apply == true");
    expect(apply).toContain('environment: demo-repoint');
    expect(apply).toContain('--apply');
    expect(wf.match(/--api-url https:\/\/api\.ebda\.app --template all --apply/g)).toHaveLength(1);
  });
});

describe('masters generator (manual, artifact only)', () => {
  const wf = readFileSync(
    path.join(ROOT, '.github/workflows/cf-demo-masters-generate.yml'),
    'utf8'
  );
  const py = readFileSync(path.join(ROOT, 'scripts/storedemo/regen-masters.py'), 'utf8');
  it('is workflow_dispatch only and writes to no bucket or store', () => {
    expect(wf).toMatch(/^on:\n {2}workflow_dispatch:/m);
    expect(wf).not.toMatch(/^ {2}push:|^ {2}schedule:|r2 object|wrangler|--apply/m);
    for (const m of wf.matchAll(/uses: (\S+)@(\S+)/g)) expect(m[2]).toMatch(/^[0-9a-f]{40}$/);
    expect(wf).toContain('upload-artifact');
    for (const block of wf.split(/^ {6}- uses: actions\/checkout/m).slice(1))
      expect(block.split('\n').slice(0, 4).join('\n')).toContain('persist-credentials: false');
  });
  it('reads a dedicated Workers-AI-only secret, never the production deploy token, and needs no macOS tool', () => {
    expect(wf).toContain('secrets.CF_WORKERS_AI_TOKEN');
    expect(wf).not.toContain('CLOUDFLARE_API_TOKEN');
    expect(wf).toContain('::error::secret CF_WORKERS_AI_TOKEN is not set');
    expect(wf).not.toMatch(/\buv run\b/);
    expect(wf).toContain('python3 -m venv');
    expect(wf).toMatch(/pillow==\d+\.\d+\.\d+/);
    expect(py).toContain("'CF_WORKERS_AI_TOKEN'");
    expect(py).not.toMatch(/sips|CLOUDFLARE_API_TOKEN/);
  });
  it('uses FLUX.2 dev, serial, sleeps after success, never prints the token, stops on 429', () => {
    expect(py).toContain('@cf/black-forest-labs/flux-2-dev');
    expect(py).toContain('time.sleep(a.sleep)');
    expect(py).toMatch(/401, 403, 429/);
    expect(py).not.toMatch(/print\([^)]*token/i);
    expect(py).not.toMatch(/ThreadPool|concurrent|asyncio/);
  });
});
