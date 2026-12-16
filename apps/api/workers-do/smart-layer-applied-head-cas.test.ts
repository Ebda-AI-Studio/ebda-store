import { beforeAll, describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { doSyncSql, runSmartLayerOp } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { ensurePlatformIndex } from './platform-index';

// putAppliedIfHead on the REAL StoreDO SQLite: the assistant's journal row for a product is written only while the product's newest live
// change is the head the price decision read. Two overlapping cuts cannot both be judged against the same journal (store#1434 review).
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
beforeAll(ensurePlatformIndex);
let n = 0;
const stub = () => e.STORE_DO.get(e.STORE_DO.idFromName(`sl-head-${++n}`));
const op = <T>(s: ReturnType<typeof stub>, name: string, args: unknown[]): Promise<T> =>
  runInDurableObject(
    s,
    (_i, state) =>
      JSON.parse(
        JSON.stringify(runSmartLayerOp(doSyncSql(state.storage as never), name, args) ?? null)
      ) as T
  );

const NOW = 1_800_000_000_000;
const SINCE = NOW - 24 * 3_600_000;
const row = (id: string, at: number, productId = 'p1', state = 'done') => ({
  id,
  storeId: 's1',
  previewId: '',
  userId: 'u1',
  tool: 'mcp:admin_update_product',
  inverse: null,
  undo: 'irreversible',
  etagAfter: '',
  appliedAt: at,
  agent: {
    keyId: 'k',
    tool: 'admin_update_product',
    label: 'x',
    productId,
    fields: {},
    reasons: [],
    state,
  },
});
type W = { ok: boolean; head: string | null };
const put = (s: ReturnType<typeof stub>, r: ReturnType<typeof row>, head: string | null) =>
  op<W>(s, 'putAppliedIfHead', [r, 'p1', head, SINCE]);

describe('putAppliedIfHead', () => {
  it('writes while the head is the expected one; a stale head writes nothing and reports the real head', async () => {
    const s = stub();
    expect(await put(s, row('a', NOW), null)).toEqual({ ok: true, head: 'a' });
    // B was judged against an empty journal: refused, and told the head moved to a
    expect(await put(s, row('b', NOW + 1), null)).toEqual({ ok: false, head: 'a' });
    expect(await op(s, 'getApplied', ['s1', 'b'])).toBeNull();
    // B judged again against head a: written
    expect(await put(s, row('b', NOW + 1), 'a')).toEqual({ ok: true, head: 'b' });
  });

  it('only this product counts; failed and undone rows are not the head', async () => {
    const s = stub();
    await op(s, 'putApplied', [row('other', NOW, 'p2')]);
    await op(s, 'putApplied', [row('failed', NOW + 1, 'p1', 'failed')]);
    await op(s, 'putApplied', [row('undone', NOW + 2)]);
    await op(s, 'markUndone', ['s1', 'undone', NOW + 3]);
    expect(await put(s, row('first', NOW + 4), null)).toEqual({ ok: true, head: 'first' });
  });

  it('rows older than the window are not the head', async () => {
    const s = stub();
    await op(s, 'putApplied', [row('old', SINCE - 1000)]);
    expect(await put(s, row('new', NOW), null)).toEqual({ ok: true, head: 'new' });
  });
});
