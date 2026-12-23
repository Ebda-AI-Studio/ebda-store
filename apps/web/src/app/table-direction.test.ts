/**
 * A shopper table's header words sit over their columns in Arabic: the sides are `text-start` / `text-end`. A `th` with
 * `text-left` / `text-right` stays on that side while the cells follow the page direction.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

describe.each(['account/orders/[id]/OrderDetailClient.tsx', 'compare/CompareClient.tsx'])(
  'table in %s',
  path => {
    const source = readFileSync(join(__dirname, path), 'utf8');
    const tables = source.match(/<table[\s\S]*?<\/table>/g) ?? [];

    it('names its sides by direction', () => {
      expect(tables.length).toBeGreaterThan(0);
      for (const table of tables) expect(table).not.toMatch(/\btext-(left|right)\b/);
    });
  }
);
