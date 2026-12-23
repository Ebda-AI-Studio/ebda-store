/**
 * Every shop address the API sends a shopper to has a page. The payment callback sent waiting payments to
 * /checkout/pending, which the storefront never had: a shopper who had just paid saw "404".
 * Read from disk: a shop address is a path written after a shop base URL, or passed to storefrontAuthLink.
 * Not followed: a path held in a variable.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '../..');
const SHOP_APP = join(root, 'apps/web/src/app');

const AFTER_SHOP_BASE =
  /\$\{(?:config\.webUrl|baseUrl|base|storefrontBaseUrl|storefrontOrigin\([^)}]*\))\}(\/(?:checkout|cart)(?:\/[a-z-]+)*)/g;
const AUTH_LINK = /storefrontAuthLink\([^;]*?['"](\/(?:checkout|cart)(?:\/[a-z-]+)*)['"]/g;

export function shopPaths(source: string): string[] {
  return [AFTER_SHOP_BASE, AUTH_LINK].flatMap(re => [...source.matchAll(re)].map(m => m[1]!));
}

const hasPage = (path: string) => existsSync(join(SHOP_APP, path, 'page.tsx'));

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(p);
    return /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
  });

describe('every shop address the API redirects to exists', () => {
  it('reads the shapes the API uses', () => {
    expect(shopPaths('res.redirect(`${baseUrl}/checkout/pending?t=1`)')).toEqual([
      '/checkout/pending',
    ]);
    expect(shopPaths("storefrontAuthLink(store, lang, '/checkout/success', env)")).toEqual([
      '/checkout/success',
    ]);
    expect(hasPage('/checkout/pending')).toBe(false);
    expect(hasPage('/checkout/success')).toBe(true);
  });

  it('finds no address without a page', () => {
    const found = sources(join(root, 'apps/api/src')).flatMap(file =>
      shopPaths(readFileSync(file, 'utf8')).map(path => ({
        file: file.slice(root.length + 1),
        path,
      }))
    );
    // a scan that stops seeing the redirects must not pass on nothing
    expect(found.length).toBeGreaterThan(8);
    expect(found.filter(f => !hasPage(f.path))).toEqual([]);
  });
});
