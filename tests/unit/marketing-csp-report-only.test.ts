import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = join(__dirname, '../../apps/marketing');
const enforced = readFileSync(join(root, 'public/_headers'), 'utf8').match(
  /^  Content-Security-Policy: (.+)$/m
)?.[1];
const reportHeader = 'content-security-policy-report-only';
const html = `<!doctype html><html><head>
<script type="application/ld+json">{"@type":"Organization"}</script>
<script src="/_next/static/chunk.js" async></script>
</head><body><script src="/site-nav.js" defer></script>
<script id="_R_">globalThis.TURBOPACK = []</script>
<script>(self.__next_f=self.__next_f||[]).push([0])</script>
<script>self.__next_f.push([1,"flight"])</script></body></html>`;

const cfg = JSON.parse(
  readFileSync(join(root, 'wrangler.jsonc'), 'utf8')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/,\s*([}\]])/g, '$1')
);

function assertNonces(body: string, nonce: string) {
  const scripts = Array.from(body.matchAll(/<script\b([^>]*)>/gi), match => match[1]);
  const executable = scripts.filter(tag => !tag.includes('application/ld+json'));
  expect(executable).not.toHaveLength(0);
  for (const tag of executable) expect(tag).toContain(`nonce="${nonce}"`);
  for (const tag of scripts.filter(tag => tag.includes('application/ld+json'))) {
    expect(tag).not.toContain('nonce=');
  }
}

describe('marketing report-only CSP on workerd', () => {
  let fixture: string;
  let worker: Miniflare;
  let baseline: Miniflare;

  function start(candidate: boolean) {
    const entry = candidate && cfg.main;
    return new Miniflare(
      convertV4MiniflareOptions({
        compatibilityDate: cfg.compatibility_date,
        modules: true,
        // The control serves the same assets without the nonce transform.
        script: entry
          ? readFileSync(join(root, entry), 'utf8')
          : 'export default { fetch(request, env) { return env.ASSETS.fetch(request) } }',
        assets: {
          directory: fixture,
          binding: entry ? cfg.assets.binding : 'ASSETS',
          run_worker_first: entry ? cfg.assets.run_worker_first : false,
          routerConfig: { has_user_worker: Boolean(entry) },
          assetConfig: {
            html_handling: cfg.assets.html_handling,
            not_found_handling: cfg.assets.not_found_handling,
          },
        },
      })
    );
  }

  beforeAll(() => {
    fixture = mkdtempSync(join(tmpdir(), 'marketing-csp-'));
    for (const dir of ['en', 'looks', '_next/static']) {
      mkdirSync(join(fixture, dir), { recursive: true });
    }
    for (const file of ['index.html', 'en/index.html', '404.html']) {
      writeFileSync(join(fixture, file), html);
    }
    for (const file of ['_headers', '_redirects', 'looks/dahab.html']) {
      copyFileSync(join(root, 'public', file), join(fixture, file));
    }
    writeFileSync(join(fixture, 'en/__next._tree.txt'), 'flight, not HTML');
    writeFileSync(join(fixture, '_next/static/chunk.js'), '/* immutable chunk */');
    worker = start(true);
    baseline = start(false);
  });

  afterAll(async () => {
    try {
      await Promise.all([worker?.dispose(), baseline?.dispose()]);
    } finally {
      if (fixture) rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('adds a fresh matching nonce to HTML scripts (but not JSON-LD), leaving enforced CSP unchanged', async () => {
    const previous = await baseline.dispatchFetch('https://ebda.app/');
    expect(previous.headers.get(reportHeader)).toBeNull();
    expect(await previous.text()).toBe(html);
    expect(enforced).toBeTruthy();
    const etag = previous.headers.get('etag');
    expect(etag).toBeTruthy();

    const nonces = new Set<string>();
    for (const [pathname, status] of [
      ['/', 200],
      ['/', 200],
      ['/en/', 200],
      ['/missing', 404],
      ['/looks/dahab', 200],
    ] as const) {
      const response = await worker.dispatchFetch(`https://ebda.app${pathname}`, {
        headers: { 'if-none-match': etag! },
      });
      expect(response.status, pathname).toBe(status);
      expect(response.headers.get('content-security-policy')).toBe(enforced);
      const report = response.headers.get(reportHeader) ?? '';
      expect(report).toContain("'strict-dynamic'");
      expect(report).toContain("'wasm-unsafe-eval'");
      expect(report).not.toContain("'unsafe-inline'");
      const nonce = report.match(/'nonce-([A-Za-z0-9+/]{22}==)'/)?.[1];
      expect(nonce, pathname).toBeTruthy();
      expect(nonces.has(nonce!)).toBe(false);
      nonces.add(nonce!);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('etag')).toBeNull();
      const body = await response.text();
      if (pathname === '/looks/dahab') expect(body).not.toMatch(/<script\b/i);
      else assertNonces(body, nonce!);
      if (pathname === '/') expect(body.replaceAll(` nonce="${nonce}"`, '')).toBe(html);
    }
  });

  it('preserves static routing, redirects, Flight and immutable chunk responses', async () => {
    const redirect = await worker.dispatchFetch('https://ebda.app/store', { redirect: 'manual' });
    expect(redirect.status).toBe(301);
    const location = redirect.headers.get('location');
    expect(location).toBeTruthy();
    expect(new URL(location!, 'https://ebda.app/store').href).toBe('https://ebda.app/');
    for (const [pathname, body] of [
      ['/en/__next._tree.txt', 'flight, not HTML'],
      ['/_next/static/chunk.js', '/* immutable chunk */'],
    ]) {
      const req = { headers: { RSC: '1' } };
      const plain = await baseline.dispatchFetch(`https://ebda.app${pathname}`, req);
      const actual = await worker.dispatchFetch(`https://ebda.app${pathname}`, req);
      expect(actual.status).toBe(200);
      expect(actual.headers.get(reportHeader)).toBeNull();
      for (const name of ['content-type', 'etag', 'cache-control', 'content-security-policy']) {
        expect(actual.headers.get(name), `${pathname} ${name}`).toBe(plain.headers.get(name));
      }
      expect(await actual.text()).toBe(body);
      await plain.text();
    }
    const navigation = await worker.dispatchFetch('https://ebda.app/en/', {
      headers: { RSC: '1' },
    });
    expect(navigation.headers.get('content-type')).toMatch(/^text\/html\b/);
    expect(await navigation.text()).toContain('self.__next_f');
  });
});
