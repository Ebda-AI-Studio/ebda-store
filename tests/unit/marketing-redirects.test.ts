import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../../apps');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

describe('the home is the Ebda Store page (Ruling HOME-IS-STORE-1): /store redirects to it in one hop', () => {
  const rules = read('marketing/public/_redirects')
    .split('\n')
    .filter(l => l.trim() && !l.startsWith('#'))
    .map(l => l.trim().split(/\s+/));
  const sources = new Set(rules.map(r => r[0]));
  it.each([
    ['/store', '/'],
    ['/store/', '/'],
    ['/en/store', '/en/'],
    ['/en/store/', '/en/'],
    ['/ar/store', '/'],
    ['/ar/store/', '/'],
  ])('%s -> %s is ONE permanent redirect and the target is not itself redirected', (src, dest) => {
    expect(rules.filter(r => r[0] === src)).toEqual([[src, dest, '301']]);
    expect(sources.has(dest)).toBe(false);
  });
  it('no redirect rule points at a /store page any more, and the fragment links land on the home', () => {
    for (const r of rules) expect(r[1]).not.toMatch(/^\/(en\/)?store/);
    expect(rules.find(r => r[0] === '/pricing')).toEqual(['/pricing', '/#pricing', '301']);
    expect(rules.find(r => r[0] === '/en/for/')).toEqual(['/en/for/', '/en/#looks', '301']);
  });
  it('there is no /store route and no hash-forward file left that would loop or shadow the redirect', () => {
    expect(existsSync(resolve(root, 'marketing/src/app/(ar)/store'))).toBe(false);
    expect(existsSync(resolve(root, 'marketing/src/app/(en)/en/store'))).toBe(false);
    expect(existsSync(resolve(root, 'marketing/public/hash-forward.js'))).toBe(false);
  });
});

describe('marketing _redirects stays within the Cloudflare dynamic-rule limit', () => {
  // Cloudflare counts every rule from the first splat/placeholder rule onward against the 100 dynamic limit;
  // the 2026-11-30 deploy of #1164 failed with 163. Dynamic rules must stay at the end of the file.
  const rules = read('marketing/public/_redirects')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'));
  const isDynamic = (l: string) => /[*:]/.test(l.split(/\s+/)[0] ?? '');
  it('no static rule follows a dynamic rule', () => {
    const firstDynamic = rules.findIndex(isDynamic);
    expect(firstDynamic).toBeGreaterThan(-1);
    expect(rules.slice(firstDynamic).filter(l => !isDynamic(l))).toEqual([]);
  });
  it('at most 100 rules from the first dynamic rule onward, and the /ar/* catch-all is last', () => {
    const firstDynamic = rules.findIndex(isDynamic);
    expect(rules.length - firstDynamic).toBeLessThanOrEqual(100);
    expect(rules[rules.length - 1]?.split(/\s+/)[0]).toBe('/ar/*');
  });
});

describe('help appPath targets exist (P0-2)', () => {
  it('account-security points at an admin route that exists', () => {
    for (const l of ['en', 'ar']) {
      expect(read(`help/content/${l}/account-security.mdx`)).toContain(
        'appPath: /account/security'
      );
    }
    expect(existsSync(resolve(root, 'admin/src/app/account/security'))).toBe(true);
  });
});
