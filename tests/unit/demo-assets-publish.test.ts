/**
 * Ruling DEMO-REGEN-1: content-hashed, add-only publish of the five demo stores' media. Pins the manifest (stable hash, changed
 * bytes -> new name, committed manifest current), reference resolution (seeds read the manifest), the publish guard (only
 * demo/<store>/<name>.<hash8>.<ext> keys, never an overwrite), the dry-run output, and the workflow shape.
 */
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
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

describe('publish guard (add-only, demo keys only)', () => {
  const entry = {
    key: 'demo/qamar/a.12345678.webp',
    bytes: 3,
    type: 'image/webp',
    file: '/x',
    store: 'qamar',
    name: 'a.webp',
  };
  const head =
    (status: number, len = 3) =>
    async () =>
      new Response(null, { status, headers: { 'content-length': String(len) } });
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
  it('an object already published with other bytes aborts instead of overwriting', async () => {
    await expect(remoteState(entry as never, head(200, 9) as never)).rejects.toThrow(
      /never overwritten/
    );
    expect(await remoteState(entry as never, head(200, 3) as never)).toBe('present');
    expect(await remoteState(entry as never, head(404) as never)).toBe('missing');
  });
  it('wranglerPut refuses a key outside demo/ and sends immutable cache headers for a real one', () => {
    const run = vi.fn(() => ({ status: 0, stderr: '' }));
    expect(() =>
      wranglerPut({ ...entry, key: 'products/x.12345678.webp' } as never, run as never)
    ).toThrow(/refused/);
    wranglerPut(entry as never, run as never);
    const args = (run.mock.calls[0] as unknown[])[1] as string[];
    expect(args).toContain('--cache-control');
    expect(args.join(' ')).toContain('immutable');
    expect(args.join(' ')).toContain('ebda-media/demo/qamar/a.12345678.webp');
    expect(args).not.toContain('delete');
  });
  it('dry run writes nothing and prints the plan; apply uploads only the missing ones and verifies all', async () => {
    const d = tmpScripts({ 'qamar-demo/assets/a.webp': 'AAA', 'qamar-demo/assets/b.webp': 'BBB' });
    const manifest = buildManifest(d);
    const keyA = `demo/qamar/${manifest.assets['qamar/a.webp'].file}`;
    const state = new Map<string, boolean>([[keyA, true]]); // a is published, b is not
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const key = url.replace('https://media.ebda.app/', '');
      const have = state.get(key) === true;
      if (!have) return new Response(null, { status: 404 });
      return init?.method === 'HEAD'
        ? new Response(null, { status: 200, headers: { 'content-length': '3' } })
        : new Response('xxx', { status: 200, headers: { 'content-type': 'image/webp' } });
    }) as typeof fetch;
    const put = vi.fn((e: { key: string }) => void state.set(e.key, true));
    const lines: string[] = [];
    const dry = await publish(manifest, {
      apply: false,
      fetchImpl,
      put,
      scriptsDir: d,
      log: l => lines.push(l),
    });
    expect(dry).toMatchObject({ uploaded: 0, planned: 1 });
    expect(put).not.toHaveBeenCalled();
    expect(lines[0]).toContain('DRY RUN: 2 demo assets, 1 already published, 1 to upload');
    expect(lines.join('\n')).toContain('would put demo/qamar/b.');
    const run = await publish(manifest, {
      apply: true,
      fetchImpl,
      put,
      scriptsDir: d,
      log: () => {},
    });
    expect(run).toMatchObject({ uploaded: 1, verified: 2 });
    expect(put).toHaveBeenCalledTimes(1);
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

describe('workflow', () => {
  const wf = readFileSync(path.join(ROOT, '.github/workflows/cf-demo-assets-publish.yml'), 'utf8');
  it('is add-only: no delete, no direct bucket verbs beyond the publish script', () => {
    expect(wf).not.toMatch(/object delete|r2 bucket|rclone|aws s3/);
  });
  it('pins every action by full SHA, runs in production with a concurrency group and timeouts', () => {
    for (const m of wf.matchAll(/uses: (\S+)@(\S+)/g)) expect(m[2]).toMatch(/^[0-9a-f]{40}$/);
    expect(wf).toContain('environment: production');
    expect(wf).toContain('group: ebda-demo-assets-production');
    expect(wf).toMatch(/paths:\n(\s+- '.*\n)*\s+- 'scripts\/\*-demo\/assets\/\*\*'/);
  });
  it('apply only on push to main or an explicit dispatch input', () => {
    expect(wf).toContain("APPLY: ${{ github.event_name == 'push' || inputs.apply == true }}");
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
  });
  it('uses FLUX.2 dev, serial, sleeps after success, never prints the token, stops on 429', () => {
    expect(py).toContain('@cf/black-forest-labs/flux-2-dev');
    expect(py).toContain('time.sleep(a.sleep)');
    expect(py).toMatch(/401, 403, 429/);
    expect(py).not.toMatch(/print\([^)]*token/i);
    expect(py).not.toMatch(/ThreadPool|concurrent|asyncio/);
  });
});
