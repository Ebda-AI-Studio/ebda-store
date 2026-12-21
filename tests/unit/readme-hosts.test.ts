/** The README's host table names the hosts of BRAND, and every app and package of the repository is in its layout. */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { BRAND } from '../../packages/shared/src/brand';

const ROOT = path.resolve(__dirname, '../..');
const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');

describe('README', () => {
  it('introduces the product under the master brand without naming providers', () => {
    const [, intro] = readme.trim().split(/\r?\n\r?\n/);
    expect(intro).toContain('Ebda Store');
    expect(intro).toContain('Ebda AI Studio');
    expect(readme).not.toMatch(/\b(?:Shopify|Cloudflare|Gemini)\b/i);
  });

  it('names the hosts of BRAND, and no old one', () => {
    const { domains, hosts } = BRAND;
    for (const h of [domains.marketing, domains.docs, domains.help, domains.status, hosts.chat])
      expect(readme).toContain(`\`${h}\``);
    expect(readme).toContain(`\`<slug>.${hosts.storeZone}\``);
    expect(readme).not.toMatch(/\bwa\.ebda\.app|<slug>\.ebda\.app/);
  });
  it('lists every app and package', () => {
    const layout = readme.match(/```(?:text)?\napps\/[\s\S]*?```/)?.[0] ?? '';
    for (const dir of ['apps', 'packages'])
      for (const e of readdirSync(path.join(ROOT, dir), { withFileTypes: true }))
        if (e.isDirectory()) expect(layout, `${dir}/${e.name}`).toContain(` ${e.name}/`);
  });
});
