import { describe, expect, it } from 'vitest';
import express from 'express';
import { lazyRouter } from '@api/lib/lazy-modules';
import { resolveLazyRouters } from '../helpers/resolve-lazy-routers';
import { buildRouteTable } from '../helpers/route-table';

describe('route scanners see lazily mounted routers (LAZY-LOAD-COST-STANDARD-1221)', () => {
  it('a lazyRouter mount walks like a static mount once resolved', async () => {
    const inner = express.Router();
    inner.get('/ping', (_q, r) => r.end());
    const outer = express.Router();
    outer.use(
      '/stores/:storeId/x',
      lazyRouter(async () => inner)
    );
    const before = (outer as unknown as { stack: Array<{ handle: { stack?: unknown[] } }> }).stack;
    expect(before[0]!.handle.stack).toBeUndefined();
    await resolveLazyRouters(outer as unknown as { stack: never[] });
    expect(Array.isArray(before[0]!.handle.stack)).toBe(true);
  });
  it('the real table lists the assistant routes that are mounted lazily', async () => {
    const table = await buildRouteTable();
    expect(table).toContain('POST /stores/:storeId/assistant/turn');
    expect(table.some(r => r.startsWith('GET /admin/assistant/flags'))).toBe(true);
  });
});
