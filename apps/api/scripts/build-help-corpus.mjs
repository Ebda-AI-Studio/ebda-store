#!/usr/bin/env node
// Builds the API's build-time Worker modules (the Worker cannot read the file system): the assistant's two assets and the model metadata.
//   apps/api/src/cf/modules/assistant-registry.mjs      the capability registry as the engine's RegistryCap list (the engine's own `toRegistryView`);
//                                                       an ES module the Worker uploads separately like the corpus, NOT part of worker.js (design note docs/design/api-bundle-registry-lazy-module.md)
//   apps/api/src/cf/modules/help-corpus.mjs             apps/help/content/{ar,en}/**/*.mdx as heading-aware chunks + a content hash (skip-if-unchanged index);
//                                                       an ES module the Worker uploads separately (wrangler `rules`), NOT part of worker.js (Ruling BUNDLE-BUDGET-12)
//   apps/api/src/cf/modules/prisma-meta.mjs             packages/cf-schema/generated/prisma-meta.json as an ES module, NOT part of worker.js
//                                                       (design note docs/design/api-bundle-prisma-meta-lazy-module.md)
// BUILD-TIME ASSETS (docs/plans/2026-11-24-help-corpus-build-time.md): all three files are git-ignored outputs, never committed. They are generated before every use:
// wrangler `build.command` (deploy, dry-run, dev), the npm-ci composite action (CI jobs), vitest globalSetup (unit + workers pools), and the pre-scripts of
// apps/api (dev/build/lint) and the root `typecheck`. `node apps/api/scripts/build-help-corpus.mjs` writes them; `--check` exits 1 when they are stale.
import { build } from 'esbuild';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isHiddenSource } from '../../help/scripts/hidden.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FDN = join(ROOT, 'packages/shared/src/foundation');
const OUT = join(ROOT, 'apps/api/src/smart-layer');

async function load() {
  const entry = `
    export { toRegistryView } from ${JSON.stringify(join(FDN, 'smart-layer/registry-view.ts'))};
    export { helpDoc, chunkHelp, corpusHash } from ${JSON.stringify(join(FDN, 'smart-layer/help.ts'))};
    export { capabilitySchema } from ${JSON.stringify(join(FDN, 'capability.ts'))};
    export { BRAND, chatGuideStart } from ${JSON.stringify(join(ROOT, 'packages/shared/src/brand/index.ts'))};`;
  const r = await build({
    stdin: { contents: entry, resolveDir: ROOT, loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  return import(
    `data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`
  );
}

const CONNECT_GUIDE = 'whatsapp/connect-your-own-number';

const walk = dir =>
  readdirSync(dir)
    .sort()
    .flatMap(n =>
      statSync(join(dir, n)).isDirectory()
        ? walk(join(dir, n))
        : n.endsWith('.mdx')
          ? [join(dir, n)]
          : []
    );

/** `contentRoot` is the folder with the ar/ and en/ article folders; the default is the real help content (tests pass a fixture). */
export async function buildAssets(contentRoot = join(ROOT, 'apps/help/content')) {
  const {
    toRegistryView,
    helpDoc,
    chunkHelp,
    corpusHash,
    capabilitySchema,
    BRAND,
    chatGuideStart,
  } = await load();
  const dir = join(ROOT, 'capabilities');
  const entries = readdirSync(dir)
    .filter(f => f.endsWith('.capability.json'))
    .sort()
    .map(f => capabilitySchema.parse(JSON.parse(readFileSync(join(dir, f), 'utf8'))));

  // chunkHelp cuts a paragraph over 800 characters at the character, in the middle of a word, and a list of steps is one paragraph: the coupon guide
  // reached the model with half a step. A long paragraph is handed over line by line, so a cut falls between two steps.
  const wholeLines = d => ({
    ...d,
    body: d.body
      .split(/\n{2,}/)
      .map(p => (p.length > 800 ? p.replace(/\n/g, '\n\n') : p))
      .join('\n\n'),
  });
  // `hidden: true` articles are published nowhere: not in the corpus, and no capability points the assistant at them
  // (the capability file keeps its helpArticle for the guard; only this generated registry drops the dead pointer).
  const docs = [];
  const hiddenSlugs = new Set();
  for (const lang of ['ar', 'en']) {
    const base = join(contentRoot, lang);
    if (!existsSync(base)) continue;
    for (const f of walk(base)) {
      const raw = readFileSync(f, 'utf8');
      const slug = relative(base, f).replace(/\.mdx$/, '');
      if (isHiddenSource(raw)) {
        hiddenSlugs.add(slug);
        continue;
      }
      // `{{STORE_ZONE}}` in an article is the store zone host (the ONE setting, BRAND.hosts.storeZone)
      const doc = helpDoc(slug, lang, raw.replaceAll('{{STORE_ZONE}}', BRAND.hosts.storeZone));
      // The assistant must not send a merchant into steps they cannot do alone yet. The line the help site draws on top of the
      // guide stands inside the "Steps" part here, because each heading is its own chunk.
      const start = slug === CONNECT_GUIDE ? chatGuideStart(lang, doc.title) : null;
      if (start)
        doc.body = doc.body.replace(
          /^## (Steps|الخطوات)$/m,
          h => `${h}\n${start.text} ${start.href}`
        );
      docs.push(wholeLines(doc));
    }
  }
  // uiLabels are derived from the titles when the registry is read (registry.ts), so they are not stored twice.
  const registry = [...toRegistryView(entries).caps.values()].map(view => {
    const cap = { ...view };
    delete cap.uiLabels;
    return { ...cap, ...(hiddenSlugs.has(cap.helpArticle) ? { helpArticle: null } : {}) };
  });

  const corpus = {
    hash: await corpusHash(docs),
    docs: docs.map(d => ({
      articleId: d.articleId,
      locale: d.locale,
      title: d.title,
      url: d.url,
      appPath: d.appPath,
      capabilityIds: d.capabilityIds,
      chunks: chunkHelp(d).map(c => c.text),
    })), // chunk id = `${articleId}:${locale}:${index}` (help-index.ts), so it is not stored
  };
  // One entry per line: a changed capability or guide is a one-line diff, never a rewrite of the whole file.
  const lines = (head, items) => `${head}\n${items.map(i => JSON.stringify(i)).join(',\n')}\n]`;
  return {
    registry: `export default ${lines('[', registry)};\n`,
    corpus: `export default {"hash":${JSON.stringify(corpus.hash)},"docs":${lines('[', corpus.docs)}};\n`,
    meta: prismaMetaModule(),
  };
}

/**
 * The prisma-lite model metadata (packages/cf-schema/generated/prisma-meta.json, about 29 KB gzip in worker.js) as its own Worker module, so it is
 * not part of worker.js: apps/api/src/cf/prisma-meta.ts loads it on the first prisma-lite read (design note
 * docs/design/api-bundle-prisma-meta-lazy-module.md). Same object, minified; the JSON stays the source of truth.
 */
export function prismaMetaModule() {
  const json = readFileSync(join(ROOT, 'packages/cf-schema/generated/prisma-meta.json'), 'utf8');
  return `export default ${JSON.stringify(JSON.parse(json))};\n`;
}

/** Where each generated file goes (all are git-ignored build outputs: docs/plans/2026-11-24-help-corpus-build-time.md). */
export const targets = ({ registry, corpus, meta }) => [
  [join('..', 'cf', 'modules', 'assistant-registry.mjs'), registry],
  [join('..', 'cf', 'modules', 'help-corpus.mjs'), corpus],
  [join('..', 'cf', 'modules', 'prisma-meta.mjs'), meta],
];

if (import.meta.url === `file://${process.argv[1]}`) {
  const assets = await buildAssets();
  const files = targets(assets);
  if (process.argv.includes('--check')) {
    // CI sanity: the files on disk are exactly what the sources produce (a missing file counts as stale).
    const stale = files
      .filter(([n, c]) => !existsSync(join(OUT, n)) || readFileSync(join(OUT, n), 'utf8') !== c)
      .map(([n]) => n);
    if (stale.length) {
      console.error(`stale: ${stale.join(', ')} (run node apps/api/scripts/build-help-corpus.mjs)`);
      process.exit(1);
    }
  } else {
    // Write only what changed: a watcher (tsx watch, vitest watch) must not see a rewrite on every start.
    for (const [n, c] of files) {
      const f = join(OUT, n);
      if (!existsSync(f) || readFileSync(f, 'utf8') !== c) writeFileSync(f, c);
    }
  }
}
