/**
 * QA-109: the product 3D viewer decodes meshopt (WebAssembly). Both hosts must allow wasm compile and still never allow eval().
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildAdminCsp } from '../../apps/admin/src/lib/csp';
import { buildStorefrontCsp } from '../../apps/web/src/lib/csp';

const ROOT = resolve(__dirname, '../..');
// GLTFLoader fetch()es embedded (EXT_texture_webp) textures from blob: URLs in Chrome: connect-src, not img-src.
const connectSrc = (c: string) => (c.match(/connect-src [^;]*/) ?? [''])[0].split(/\s+/);
const NONCE = 'AAAAAAAAAAAAAAAAAAAAAA==';
const scriptSrc = (c: string) => (c.match(/(?:^|; )script-src [^;]*/) ?? [''])[0].split(/\s+/);

describe("'wasm-unsafe-eval' for the 3D viewer, never 'unsafe-eval'", () => {
  it.each(['/', '/stores/abc/products/p1/edit', '/stores/abc/builder'])('admin %s', p => {
    const c = buildAdminCsp({ nonce: NONCE, pathname: p, apiOrigin: 'https://api.ebda.app' });
    expect(scriptSrc(c)).toContain("'wasm-unsafe-eval'");
    expect(scriptSrc(c)).not.toContain("'unsafe-eval'");
    expect(scriptSrc(c)).not.toContain("'unsafe-inline'");
    expect(scriptSrc(c)).toContain("'strict-dynamic'");
    expect(c).toContain("worker-src 'self' blob:");
  });

  it('storefront', () => {
    const c = buildStorefrontCsp(NONCE);
    expect(scriptSrc(c)).toContain("'wasm-unsafe-eval'");
    expect(scriptSrc(c)).not.toContain("'unsafe-eval'");
    expect(c).toContain('https://media.ebda.app');
    expect(connectSrc(c)).toContain('blob:');
  });

  it('marketing (static _headers CSP)', () => {
    const headers = readFileSync(resolve(ROOT, 'apps/marketing/public/_headers'), 'utf8');
    const csp = headers.match(/Content-Security-Policy: ([^\n]*)/)?.[1] ?? '';
    expect(scriptSrc(csp)).toContain("'wasm-unsafe-eval'");
    expect(scriptSrc(csp)).not.toContain("'unsafe-eval'");
    expect(csp).toContain("worker-src 'self' blob:");
    expect(connectSrc(csp)).toContain('blob:');
  });

  // The class guard: QA-109 fixed admin + storefront but missed marketing, because the list
  // above was hand-written. Every app that imports the viewer must have a case here.
  it('every app that imports the 3D viewer is covered above', () => {
    const covered = new Set(['admin', 'web', 'marketing']);
    const users = readdirSync(resolve(ROOT, 'apps')).filter(app => {
      const src = resolve(ROOT, 'apps', app, 'src');
      if (!existsSync(src)) return false;
      const walk = (d: string): boolean =>
        readdirSync(d, { withFileTypes: true }).some(e =>
          e.isDirectory()
            ? e.name !== 'node_modules' && walk(resolve(d, e.name))
            : /\.(tsx?|jsx?)$/.test(e.name) &&
              readFileSync(resolve(d, e.name), 'utf8').includes('@ebda/ui/model3d')
        );
      return walk(src);
    });
    expect(users.length).toBeGreaterThan(0);
    expect(users.filter(a => !covered.has(a))).toEqual([]);
  });

  it('the admin local .glb preview can fetch its blob: URL', () => {
    const c = buildAdminCsp({ nonce: NONCE, pathname: '/', apiOrigin: 'https://api.ebda.app' });
    expect((c.match(/connect-src [^;]*/) ?? [''])[0].split(/\s+/)).toContain('blob:');
  });
});
