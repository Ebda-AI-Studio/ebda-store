import { beforeAll, describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { doSyncSql, runSmartLayerOp } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { ensurePlatformIndex } from './platform-index';

// "Recent changes" of the assistant panel (listApplied) on the REAL StoreDO SQLite: only this store, only this person, only the last 24 hours, the card's
// summary and rows from the stored preview, and never the stored arguments or the inverse.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
beforeAll(ensurePlatformIndex);
let n = 0;
const stub = () => e.STORE_DO.get(e.STORE_DO.idFromName(`sl-recent-${++n}`));
const op = <T>(s: ReturnType<typeof stub>, name: string, args: unknown[]): Promise<T> =>
  runInDurableObject(
    s,
    (_i, state) =>
      JSON.parse(
        JSON.stringify(runSmartLayerOp(doSyncSql(state.storage as never), name, args) ?? null)
      ) as T
  );

const H = 3_600_000;
const NOW = 1_800_000_000_000;
const preview = (id: string, storeId: string, userId: string) => ({
  id,
  storeId,
  userId,
  turnId: 't',
  tool: 'product_update_fields',
  args: { productId: 'p1', price: 650 },
  draft: {
    summary: { ar: 'هعدّل السعر', en: 'Update the price' },
    rows: [{ label: { ar: 'السعر', en: 'Price' }, before: '600 EGP', after: '650 EGP' }],
    affectedCount: 1,
    etag: 'e',
    payload: { args: { productId: 'p1', price: 650 }, restore: { price: 600 } },
  },
  policy: 'preview',
  reasons: [],
  undo: 'reversible',
  payloadHash: 'h',
  createdAt: NOW,
  releaseId: 'r',
  status: 'applied',
});
const applied = (
  id: string,
  previewId: string,
  storeId: string,
  userId: string,
  at: number,
  over = {}
) => ({
  id,
  storeId,
  previewId,
  userId,
  tool: 'product_update_fields',
  inverse: { tool: 'product_update_fields', args: { productId: 'p1', price: 600 } },
  undo: 'reversible',
  etagAfter: 'ea',
  appliedAt: at,
  ...over,
});
const seed = async (s: ReturnType<typeof stub>) => {
  for (const [id, st, u] of [
    ['pv-a', 's1', 'u1'],
    ['pv-b', 's1', 'u2'],
    ['pv-c', 's2', 'u1'],
    ['pv-d', 's1', 'u1'],
    ['pv-e', 's1', 'u1'],
  ] as const)
    await op(s, 'putPreview', [preview(id, st, u)]);
  await op(s, 'putApplied', [applied('a-mine', 'pv-a', 's1', 'u1', NOW - 1 * H)]);
  await op(s, 'putApplied', [applied('a-other-user', 'pv-b', 's1', 'u2', NOW - 1 * H)]);
  await op(s, 'putApplied', [applied('a-other-store', 'pv-c', 's2', 'u1', NOW - 1 * H)]);
  await op(s, 'putApplied', [applied('a-old', 'pv-d', 's1', 'u1', NOW - 25 * H)]);
  await op(s, 'putApplied', [
    applied('a-noundo', 'pv-e', 's1', 'u1', NOW - 2 * H, { inverse: null, undo: 'irreversible' }),
  ]);
};
type Row = {
  appliedId: string;
  summary: unknown;
  rows: unknown;
  hasInverse: boolean;
  undoneAt: number | null;
};
const list = (s: ReturnType<typeof stub>, store: string, user: string) =>
  op<Row[]>(s, 'listApplied', [store, user, NOW - 24 * H, 30]);

describe('listApplied (recent assistant changes)', () => {
  it('returns only this store, this person and the last 24 hours, newest first', async () => {
    const s = stub();
    await seed(s);
    expect((await list(s, 's1', 'u1')).map(r => r.appliedId)).toEqual(['a-mine', 'a-noundo']);
  });
  it('another person and another store see only their own', async () => {
    const s = stub();
    await seed(s);
    expect((await list(s, 's1', 'u2')).map(r => r.appliedId)).toEqual(['a-other-user']);
    expect((await list(s, 's2', 'u1')).map(r => r.appliedId)).toEqual(['a-other-store']);
    expect(await list(s, 's3', 'u1')).toEqual([]);
  });
  it('carries what the card showed, and says whether there is an undo, but never the arguments or the inverse', async () => {
    const s = stub();
    await seed(s);
    const [first, second] = await list(s, 's1', 'u1');
    expect(first).toMatchObject({
      summary: { en: 'Update the price' },
      rows: [{ before: '600 EGP', after: '650 EGP' }],
      hasInverse: true,
    });
    expect(second).toMatchObject({ hasInverse: false });
    const text = JSON.stringify(await list(s, 's1', 'u1'));
    expect(text).not.toContain('"args"');
    expect(text).not.toContain('"inverse"');
    expect(text).not.toContain('"payload"');
  });
  it('an undone change keeps its undone time so the route can leave it out', async () => {
    const s = stub();
    await seed(s);
    await op(s, 'markUndone', ['s1', 'a-mine', NOW]);
    expect((await list(s, 's1', 'u1'))[0]).toMatchObject({ appliedId: 'a-mine', undoneAt: NOW });
  });
});
