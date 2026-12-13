/**
 * The Worker loads the prisma-lite model metadata from its own module (apps/api/src/cf/prisma-meta.ts, design note
 * docs/design/api-bundle-prisma-meta-lazy-module.md). The module must hold exactly the generated JSON, or every prisma-lite
 * read would run against the wrong model list.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { prismaMeta } from '../../apps/api/src/cf/prisma-meta';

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
    expect(Object.keys((meta as { models: object }).models).length).toBeGreaterThan(10);
  });
  it('is cached per isolate (one load, the same object)', async () => {
    expect(await prismaMeta()).toBe(await prismaMeta());
  });
});
