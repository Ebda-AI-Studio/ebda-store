/**
 * Only the products page shows filters (`ProductsClient` + `ProductsPageBody`). Every other storefront list of
 * products says `facets=0`, so the api never reads the shop's product options for an answer nobody draws.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(__dirname, '../../apps/web/src');
/** These draw the filter sidebar. `lib/api.ts` is the client itself. */
const WITH_FILTERS = [
  'app/products/ProductsClient.tsx',
  'app/products/ProductsPageBody.tsx',
  'lib/api.ts',
];

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
  f => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !WITH_FILTERS.includes(f)
);

/** The text of each list request in a file: a server fetch of the address, or a client `getProducts` call. */
function asks(source: string): string[] {
  // Every address is a template literal, so it ends at the next backtick (`join(',')` holds quotes).
  const fetched = source.match(/\/public\/products\?[^`]*(?=`)/g) ?? [];
  // The deals row never has filters.
  const addresses = fetched.filter(a => !a.includes('sort=on_sale'));
  // `api.getProducts(` and the chained `api\n.getProducts(`; the argument runs to the MATCHING bracket.
  const calls = [...source.matchAll(/\.getProducts\(/g)].map(m => {
    const from = m.index! + m[0].length;
    let to = from;
    for (let depth = 1; to < source.length; to++) {
      if (source[to] === '(') depth++;
      else if (source[to] === ')' && --depth === 0) break;
    }
    const arg = source.slice(from, to).trim();
    if (arg.startsWith('{')) return arg;
    // A named `params` object: read where it is built.
    return source.match(new RegExp(`const ${arg}\\b[^=]*=\\s*(\\{[^}]*\\})`))?.[1] ?? arg;
  });
  return [...addresses, ...calls];
}

describe('storefront product lists with no filter sidebar', () => {
  const found = files.flatMap(file =>
    asks(readFileSync(path.join(SRC, file), 'utf8')).map(ask => ({ file, ask }))
  );

  it('are all seen', () => {
    expect(new Set(found.map(f => f.file)).size).toBeGreaterThanOrEqual(9);
  });

  it('say facets=0', () => {
    const missing = found.filter(({ ask }) => !/facets(=0|: '0')/.test(ask));
    expect(missing).toEqual([]);
  });
});
