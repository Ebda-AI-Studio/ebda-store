// Register rows 808 + 809, on workerd (the production runtime, rule 24). A store that was CLOSED when it was backed up must restore:
// the real restore driver (scripts/ops/lib/cf-drill.mjs restoreStoreOverHttp) replays through the real StoreDO.fetch `__import`, and
// the DO answers 423 STORE_CLOSED to every `__import` once do_flags.closed = 1 is in. So do_flags has to be replayed LAST (store#1233).
// Reverting that ordering makes the products import 423 mid-replay and this test fails.
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
// @ts-expect-error plain .mjs ops script, no types
import { restoreStoreOverHttp, closedStoreWarnings } from '../../../scripts/ops/lib/cf-drill.mjs';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stub = (n: string) => e.STORE_DO.get(e.STORE_DO.idFromName(n));

function driver(target: string) {
  const s = stub(target);
  const call = async (method: string, path: string, body?: string, ctype?: string) => {
    const res = await s.fetch(`https://do.test${path}`, {
      method,
      body,
      headers: ctype ? { 'content-type': ctype } : undefined,
    });
    const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${String(j.code ?? j.error ?? '')}`);
    return j;
  };
  return {
    post: (p: string, body: string, ctype: string) => call('POST', p, body, ctype),
    get: (p: string) => call('GET', p),
    raw: (p: string, body: string, ctype: string) =>
      s.fetch(`https://do.test${p}`, { method: 'POST', body, headers: { 'content-type': ctype } }),
  };
}

const PRODUCT_COLS = ['id', 'store_id', 'name', 'slug', 'price', 'status'];
const dumpOf = (closed: boolean) => [
  {
    table: 'products',
    columns: PRODUCT_COLS,
    pk: ['id'],
    rows: [
      ['p1', 'cs-store', 'Mug', 'mug', 500, 'active'],
      ['p2', 'cs-store', 'Cup', 'cup', 700, 'active'],
    ],
  },
  {
    table: 'do_flags',
    columns: ['name', 'value'],
    pk: ['name'],
    rows: closed ? [['closed', 1]] : [],
  },
];

describe('restoring the backup of a CLOSED store (replay order, store#1233)', () => {
  it('replays do_flags last: no 423 mid-replay, the data is back and the store ends closed', async () => {
    const T = 'cs-target-closed';
    const d = driver(T);
    const res = await restoreStoreOverHttp(d.post, T, dumpOf(true), 'batch-1', d.get);
    expect(res.fk?.violations ?? 0).toBe(0);
    const prod = res.tables.products;
    expect(prod.count).toBe(2);
    expect(res.tables.do_flags.count).toBeGreaterThanOrEqual(1);
    // the store ends CLOSED: the DO now refuses a further import (423), which is exactly what a retained closed store must do
    const after = await d.raw(
      `/cutover/stores/${T}/__import`,
      JSON.stringify({
        batch: 'batch-2',
        table: 'products',
        page: 0,
        columns: PRODUCT_COLS,
        pk: ['id'],
      }) + '\n',
      'application/x-ndjson'
    );
    expect(after.status).toBe(423);
    expect(((await after.json()) as { code: string }).code).toBe('STORE_CLOSED');
  });

  it('control: an open store restores and stays open (a further import is accepted)', async () => {
    const T = 'cs-target-open';
    const d = driver(T);
    await restoreStoreOverHttp(d.post, T, dumpOf(false), 'batch-1', d.get);
    const after = await d.raw(
      `/cutover/stores/${T}/__import`,
      JSON.stringify({
        batch: 'batch-2',
        table: 'products',
        page: 0,
        columns: PRODUCT_COLS,
        pk: ['id'],
      }) + '\n',
      'application/x-ndjson'
    );
    expect(after.status).not.toBe(423);
  });

  it('the tool warns about the closed-store caveats, and only for a closed store', () => {
    const w: string[] = closedStoreWarnings(dumpOf(true));
    const text = w.join('\n');
    expect(text).toMatch(/stays closed/);
    expect(text).toMatch(/LAST/);
    expect(text).toMatch(/FRESH StoreDO/);
    expect(closedStoreWarnings(dumpOf(false))).toEqual([]);
  });
});
