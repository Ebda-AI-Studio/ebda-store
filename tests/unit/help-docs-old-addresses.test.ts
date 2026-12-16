import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Row 3221 (HELP-DOCS-REVISE-1): the help and docs articles name the right addresses. A merchant's shop is `<slug>.myebda.com`; the only
// `<name>.ebda.app` hosts that exist are Ebda's own products and tools. An article that sends a merchant to `amelia.ebda.app` (the old shop
// address) sends them nowhere, so a new one fails here instead of going live.
const ROOT = join(__dirname, '../..');
const DIRS = [
  'apps/help/content',
  'apps/docs/content',
  'apps/help/wa-source',
  'apps/docs/wa-source',
];
const PRODUCT_HOSTS = new Set([
  'help',
  'docs',
  'api',
  'accounts',
  'store',
  'orders',
  'status',
  'wa',
  'chat',
  'cf',
  'www',
  'admin',
  'crm',
]);

const walk = (d: string): string[] =>
  readdirSync(d).flatMap(n => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

/** every `<label>.ebda.app` host in `text` whose label is not an Ebda product host */
function oldShopAddresses(text: string): string[] {
  return [...text.matchAll(/\b([a-z0-9][a-z0-9-]*)\.ebda\.app\b/g)]
    .map(m => m[1])
    .filter(label => !PRODUCT_HOSTS.has(label));
}

describe('help and docs never send a merchant to an old shop address', () => {
  it('the scanner catches the old shop address and lets product hosts through', () => {
    expect(oldShopAddresses('Open https://amelia.ebda.app/ar to see your shop')).toEqual([
      'amelia',
    ]);
    expect(
      oldShopAddresses(
        'Sign in at https://store.ebda.app, read https://help.ebda.app/ar and https://yourshop.myebda.com'
      )
    ).toEqual([]);
  });
  it('no article under apps/help or apps/docs names an old shop address', () => {
    const files = DIRS.flatMap(d => walk(join(ROOT, d)));
    expect(files.length).toBeGreaterThan(20);
    const bad = files.flatMap(f =>
      oldShopAddresses(readFileSync(f, 'utf8')).map(
        h => `${f.slice(ROOT.length + 1)}: ${h}.ebda.app`
      )
    );
    expect(bad).toEqual([]);
  });
});
