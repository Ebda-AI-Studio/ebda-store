/**
 * The Worker loads the prisma-lite model metadata from its own module (apps/api/src/cf/prisma-meta.ts, design note
 * docs/design/api-bundle-prisma-meta-lazy-module.md). The module must hold exactly the generated JSON, or every prisma-lite
 * read would run against the wrong model list.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadFirst, prismaMeta } from '../../apps/api/src/cf/prisma-meta';

const json = JSON.parse(
  fs.readFileSync(
    path.resolve(__dirname, '../../packages/cf-schema/generated/prisma-meta.json'),
    'utf8'
  )
);

describe('prisma-meta module', () => {
  it('loads the same model metadata as packages/cf-schema/generated/prisma-meta.json', async () => {
    const meta = await prismaMeta();
    expect(meta).toEqual(json);
  });

  const notFound = (spec: string) =>
    Object.assign(new Error(`Cannot find module '${spec}'`), { code: 'ERR_MODULE_NOT_FOUND' });

  it('reports the real load error, not the "not found" of the path this runtime does not have, in either order', async () => {
    const broken = new SyntaxError('Unexpected token in prisma-meta.mjs');
    const load = (failing: Record<string, Error>) => async (spec: string) => {
      throw failing[spec];
    };
    await expect(loadFirst(['a', 'b'], load({ a: notFound('a'), b: broken }))).rejects.toBe(broken);
    await expect(loadFirst(['a', 'b'], load({ a: broken, b: notFound('b') }))).rejects.toBe(broken);
  });

  it('stops at the first path that loads and never tries the next', async () => {
    const tried: string[] = [];
    await expect(
      loadFirst(['a', 'b'], async s => {
        tried.push(s);
        return `meta-${s}`;
      })
    ).resolves.toBe('meta-a');
    expect(tried).toEqual(['a']);
  });

  it('with both paths missing, the first not-found is reported; a later path that loads is used', async () => {
    const first = notFound('a');
    await expect(
      loadFirst(['a', 'b'], async s => {
        throw s === 'a' ? first : notFound('b');
      })
    ).rejects.toBe(first);
    await expect(
      loadFirst(['a', 'b'], async s => {
        if (s === 'a') throw notFound('a');
        return 'meta-b';
      })
    ).resolves.toBe('meta-b');
  });
});
