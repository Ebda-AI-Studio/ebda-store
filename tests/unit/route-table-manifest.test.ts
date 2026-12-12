/**
 * N-15 / Ruling GEN-OUT-2: the route table the Workers route sweep (apps/api/workers-test/route-sweep.test.ts) walks. The sweep runs
 * inside workerd, where the Express router table cannot be imported, so the REAL table (`@api/routes`, every mount, every nested
 * router) is flattened into `apps/api/workers-test/route-table.json`. That file is a GIT-IGNORED build output (it re-conflicted every
 * route PR when committed): this test is its generator. `npm run gen:route-table` (also the first step of `cf:test`) runs it, so the
 * sweep always walks the current table. The coverage assertions fail when the generated file misses any real route.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildRouteTable, leafRoutes } from '../helpers/route-table';

const FILE = path.resolve(__dirname, '../../apps/api/workers-test/route-table.json');

describe('route table generator (N-15, GEN-OUT-2)', () => {
  it('writes apps/api/workers-test/route-table.json and it covers every route of the real router table', async () => {
    const uniq = await buildRouteTable();
    expect(uniq.length).toBeGreaterThan(200);
    writeFileSync(FILE, JSON.stringify(uniq, null, 2) + '\n');

    const onDisk = JSON.parse(readFileSync(FILE, 'utf8')) as string[];
    const leaves = await leafRoutes();
    expect(leaves.length).toBeGreaterThanOrEqual(uniq.length);
    // Every route declared anywhere in the router tree is in the file (method + its own declared path as the row's tail).
    const missing = leaves.filter(
      ([m, p]) => !onDisk.some(row => row.startsWith(`${m} `) && row.endsWith(p === '/' ? '' : p))
    );
    expect(missing).toEqual([]);
  }, 60_000);
});
