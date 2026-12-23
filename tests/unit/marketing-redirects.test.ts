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
    expect(rules.find(r => r[0] === '/en/for/')).toEqual([
      '/en/for/',
      '/en/features/#looks',
      '301',
    ]);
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
  it('at most 100 rules from the first dynamic rule onward', () => {
    const firstDynamic = rules.findIndex(isDynamic);
    expect(rules.length - firstDynamic).toBeLessThanOrEqual(100);
  });
  it('no two splat rules match the same address: the live edge does not keep the order of this file (register 730)', () => {
    const splats = rules.filter(isDynamic).map(l => l.split(/\s+/)[0] as string);
    // prefix test below is only valid for trailing splats, so any other dynamic form fails here first
    for (const s of splats) expect(s).toMatch(/^[^*:]+\/\*$/);
    const prefixes = splats.map(s => s.slice(0, -1));
    const overlaps = prefixes.flatMap(a =>
      prefixes.filter(b => a !== b && b.startsWith(a)).map(b => `${a}* covers ${b}*`)
    );
    expect(overlaps).toEqual([]);
  });
});

describe('the old /ar prefix goes to the end in ONE hop (register 730)', () => {
  const rules = read('marketing/public/_redirects')
    .split('\n')
    .filter(l => l.trim() && !l.startsWith('#'))
    .map(l => l.trim().split(/\s+/) as [string, string, string]);
  const target = new Map(rules.map(r => [r[0], r[1]]));
  const roots = rules.filter(([from]) => !/^\/(en|ar)(\/|$)/.test(from) && !from.includes('*'));
  it('every Arabic address with a rule has an /ar line with the same end', () => {
    expect(roots.length).toBeGreaterThan(50);
    for (const [from, to] of roots) expect([from, target.get(`/ar${from}`)]).toEqual([from, to]);
  });
  it('no /ar line ends on an address that redirects again', () => {
    const ar = rules.filter(([from]) => from.startsWith('/ar'));
    for (const [from, to] of ar) expect([from, target.has(to)]).toEqual([from, false]);
  });
  it('an unknown /ar/services/ address goes to the services page of the company site', () => {
    expect(rules.filter(([from]) => from === '/ar/services/*')).toEqual([
      ['/ar/services/*', target.get('/services/*'), '301'],
    ]);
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
