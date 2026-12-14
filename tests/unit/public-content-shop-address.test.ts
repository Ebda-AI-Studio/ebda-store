/**
 * HELP-DOCS-REVISE-1: public text (help, docs, marketing copy, llms*.txt) names a shop on the store zone
 * (`<name>.myebda.com`, BRAND.hosts.storeZone), never as `<name>.ebda.app`. Ebda's own hosts (store., accounts., help., ...)
 * and the reserved names stay on ebda.app and are allowed. The old host still opens but is not what we tell people to use.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND } from '../../packages/shared/src/brand';
import { isLegacyReservedSlug } from '../../packages/shared/src/hosts';

const ROOT = path.resolve(__dirname, '../..');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(mdx|md|txt|ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const FILES = [
  ...walk(path.join(ROOT, 'apps/help/content')),
  ...walk(path.join(ROOT, 'apps/docs/content')),
  path.join(ROOT, 'apps/marketing/public/llms.txt'),
  path.join(ROOT, 'apps/marketing/public/llms-full.txt'),
  path.join(ROOT, 'apps/marketing/src/lib/content.ts'),
  path.join(ROOT, 'apps/marketing/src/lib/capabilities.ts'),
];

// labels of Ebda's own hosts (BRAND.domains / BRAND.hosts) plus every reserved name
const OWN_LABELS = new Set(
  [...Object.values(BRAND.domains), ...Object.values(BRAND.hosts)]
    .filter((v): v is string => typeof v === 'string')
    .map(v => v.replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(h => h.endsWith('.ebda.app'))
    .map(h => h.slice(0, -'.ebda.app'.length))
    .concat(['cf', 'wa', 'media', 'cdn', 'os', 'api'])
);

/** `<label>.ebda.app` (or a bare `.ebda.app`) that is not one of Ebda's own hosts. */
export function shopOnLegacyHost(text: string): string[] {
  const hits: string[] = [];
  for (const m of text.matchAll(/(?<![\w@.-])((?:<[^>\s]+>|[\w-])*)\.ebda\.app/g)) {
    const label = m[1].toLowerCase();
    if (label && (OWN_LABELS.has(label) || isLegacyReservedSlug(label))) continue;
    hits.push(m[0]);
  }
  return hits;
}

describe('public content shows shops on the store zone', () => {
  it('the zone used in copy is the one shared setting', () => {
    expect(BRAND.hosts.storeZone).toBe('myebda.com');
  });

  it('the matcher flags a shop on .ebda.app and allows Ebda hosts', () => {
    expect(shopOnLegacyHost('open yourshop.ebda.app now')).toEqual(['yourshop.ebda.app']);
    expect(shopOnLegacyHost('<slug>.ebda.app and `.ebda.app`')).toHaveLength(2);
    expect(
      shopOnLegacyHost('store.ebda.app, api.ebda.app, cf.ebda.app, a@ebda.app, ebda.app')
    ).toEqual([]);
  });

  it.each(FILES.map(f => [path.relative(ROOT, f), f]))('%s', (_rel, file) => {
    expect(shopOnLegacyHost(readFileSync(file, 'utf8'))).toEqual([]);
  });
});
