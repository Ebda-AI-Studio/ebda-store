import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../../apps');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

describe('marketing redirects and hash forward (P1-9, P1-10, P1-12)', () => {
  it('every internal /store target carries the trailing slash so it is one hop', () => {
    const rules = read('marketing/public/_redirects')
      .split('\n')
      .filter(l => l.trim() && !l.startsWith('#'));
    const storeTargets = rules
      .map(l => l.split(/\s+/)[1])
      .filter(t => /^\/(en\/)?store/.test(t ?? ''));
    expect(storeTargets.length).toBeGreaterThan(0);
    for (const t of storeTargets) expect(t).toMatch(/^\/(en\/)?store\/(#.*)?$/);
  });
  it('the studio home loads hash-forward.js and the file forwards to /store/', () => {
    expect(existsSync(resolve(root, 'marketing/public/hash-forward.js'))).toBe(true);
    expect(read('marketing/src/components/StudioHome.tsx')).toContain('src="/hash-forward.js"');
    expect(read('marketing/public/hash-forward.js')).toContain("'/store/'");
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
