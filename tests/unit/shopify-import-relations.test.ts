import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  IMPORTER_OR_SYSTEM_RELATIONS,
  MERCHANT_RELATIONS,
  TO_ONE_RELATIONS,
} from '../../apps/api/src/services/shopify-import.service';

// The Shopify importer deletes a half-made draft only when nothing of the merchant's is attached to it. "Attached" is every relation
// of the Product model. This test reads the relations from schema.prisma and fails when one is added (or removed) and the importer's
// two lists do not name it: the author then has to decide, for the new table, whether a row there is the merchant's work.
const schema = readFileSync(
  resolve(__dirname, '../../packages/database/prisma/schema.prisma'),
  'utf8'
);
const productModel = schema.match(/^model Product \{[\s\S]*?^\}/m)![0];
const modelNames = new Set([...schema.matchAll(/^model (\w+) \{/gm)].map(m => m[1]));

/** field name, type, list or not, for every field of the Product model whose type is another model */
const relations = [...productModel.matchAll(/^\s+(\w+)\s+(\w+)(\[\])?(\?)?(\s|$)/gm)]
  .filter(m => modelNames.has(m[2]))
  .map(m => ({ name: m[1], list: m[3] === '[]' }));

describe('shopify import: every relation of Product is considered', () => {
  it('the schema has relations (the reader works)', () => {
    expect(relations.length).toBeGreaterThan(20);
    expect(relations.map(r => r.name)).toContain('variants');
  });

  it('every relation of Product is in exactly one of the two lists, and the lists name nothing else', () => {
    const listed = [...IMPORTER_OR_SYSTEM_RELATIONS, ...MERCHANT_RELATIONS] as string[];
    const fromSchema = relations.map(r => r.name).sort();
    expect([...listed].sort()).toEqual(fromSchema);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('a merchant relation that is a single row (not a list) is filtered as one', () => {
    const single = relations
      .filter(r => !r.list && (MERCHANT_RELATIONS as readonly string[]).includes(r.name))
      .map(r => r.name)
      .sort();
    expect([...TO_ONE_RELATIONS].sort()).toEqual(single);
  });
});
