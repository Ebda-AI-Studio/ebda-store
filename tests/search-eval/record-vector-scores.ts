#!/usr/bin/env tsx
/**
 * Records REAL bge-m3 cosine scores for the vector cut-off eval (Ruling SEARCH-CUTOFF-1). MANUAL: it needs the local embed proxy
 * (embed-proxy/, Workers AI through `wrangler login`, 127.0.0.1 only, started and stopped by this run; the same proxy as
 * `npm run search:eval -- --real`). It embeds every product doc and every query of vector-eval-set.ts exactly as production
 * does (`buildEmbedDoc`, `queryEmbedText`) and writes the full product x query cosine matrix to vector-scores.json, so
 * `tests/unit/search-vector-cutoff-eval.test.ts` can replay the cut-off offline. Nothing is sent to or read from a store.
 *   npx tsx tests/search-eval/record-vector-scores.ts
 */
import { writeFileSync } from 'node:fs';
import { startEmbedProxy } from './proxy';
import { VECTOR_SHOPS } from './vector-eval-set';
import { buildEmbedDoc } from '../../packages/repo/src/do/search-vectors';
import { queryEmbedText } from '../../apps/api/src/lib/search/query-text';

const cosine = (a: number[], b: number[]): number => {
  let d = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return d / Math.sqrt(na * nb);
};

async function main(): Promise<void> {
  const proxy = await startEmbedProxy(4);
  try {
    const out: unknown[] = [];
    for (const shop of VECTOR_SHOPS) {
      const docs = shop.products.map(p => buildEmbedDoc(p)!);
      const qTexts = shop.queries.map(q => queryEmbedText(q.q));
      const vecs = await proxy.embed([...docs, ...qTexts]);
      const pv = vecs.slice(0, docs.length);
      const qv = vecs.slice(docs.length);
      out.push({
        shop: shop.shop,
        queries: shop.queries.map((q, i) => ({
          q: q.q,
          text: qTexts[i],
          scores: Object.fromEntries(
            shop.products.map((p, j) => [p.key, Math.round(cosine(qv[i]!, pv[j]!) * 10000) / 10000])
          ),
        })),
      });
    }
    writeFileSync(
      new URL('./vector-scores.json', `file://${__dirname}/`),
      JSON.stringify(
        {
          note: 'Real @cf/baai/bge-m3 cosine scores, product doc = buildEmbedDoc(nameAr, name), query = queryEmbedText(q). Recorded by record-vector-scores.ts.',
          model: '@cf/baai/bge-m3',
          recordedAt: new Date().toISOString().slice(0, 10),
          shops: out,
        },
        null,
        1
      ) + '\n'
    );
    console.log('recorded', out.length, 'shops');
  } finally {
    proxy.stop();
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
