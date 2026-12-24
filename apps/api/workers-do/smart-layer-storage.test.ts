import { beforeAll, describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { doSyncSql, encodeRpc, runSmartLayerOp, SMART_LAYER_OPS } from '@ebda-src/repo';
import {
  runSmartLayerStorageContract,
  undoApplied,
  UNDO_WINDOW_MS,
} from '@ebda/shared/smart-layer';
import { doStorage } from '../src/smart-layer/storage-do';
import { storeTables } from '../src/cf/store-do/tables';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { ensurePlatformIndex } from './platform-index';

// The engine's EXECUTABLE storage contract against the REAL StoreDO SQLite (workerd). The DO is bound to ONE store at its RPC boundary
// (StoreMismatch), so the contract's two store ids (s1, s2: the isolation cases) run through the journal operations inside the DO, where
// the `store_id` predicates are what isolates; a second block proves the bound RPC path refuses another store.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
beforeAll(ensurePlatformIndex);
let n = 0;
const fresh = () => e.STORE_DO.get(e.STORE_DO.idFromName(`sl-contract-${++n}`));
const inDo = <T>(stub: ReturnType<typeof fresh>, op: string, args: unknown[]): Promise<T> =>
  runInDurableObject(
    stub,
    (_i, state) =>
      JSON.parse(
        JSON.stringify(runSmartLayerOp(doSyncSql(state.storage as never), op, args) ?? null)
      ) as T
  );

const make = () => {
  const stub = fresh();
  return doStorage((op, args) => inDo(stub, op, args));
};
runSmartLayerStorageContract(make, {
  describe,
  it,
  expect: v => ({
    toBe: x => expect(v).toBe(x),
    toEqual: x => expect(v).toEqual(x),
    toBeNull: () => expect(v).toBeNull(),
    toBeGreaterThan: x => expect(v as number).toBeGreaterThan(x),
  }),
});

const bound = async (store: string) => {
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store (as the money tests do)
  return stub;
};
const turn = (storeId: string) => ({
  id: 't1',
  storeId,
  conversationId: 'c1',
  userId: 'u1',
  role: 'merchant',
  maskedText: 'hi',
  at: Date.now(),
  releaseId: 'r',
});

describe('assistant journal on the StoreDO: the bound RPC path', () => {
  it('appendTurn then loadTurns returns it, and another store id is refused at the boundary (STORE_MISMATCH 403)', async () => {
    const stub = await bound('sl-store-a');
    expect(
      (await stub.smartLayerOp('sl-store-a', 'appendTurn', JSON.stringify([turn('sl-store-a')]))).ok
    ).toBe(true);
    const read = await stub.smartLayerOp(
      'sl-store-a',
      'loadTurns',
      JSON.stringify(['sl-store-a', 'c1', 10])
    );
    expect(read.ok && (JSON.parse(read.json) as Array<{ id: string }>).map(t => t.id)).toEqual([
      't1',
    ]);
    expect(
      await stub.smartLayerOp('sl-store-b', 'loadTurns', JSON.stringify(['sl-store-b', 'c1', 10]))
    ).toMatchObject({ ok: false, code: 'STORE_MISMATCH', status: 403 });
    // and another store's own DO never holds it
    const other = await bound('sl-store-b');
    const r = await other.smartLayerOp(
      'sl-store-b',
      'loadTurns',
      JSON.stringify(['sl-store-b', 'c1', 10])
    );
    expect(r.ok && JSON.parse(r.json)).toEqual([]);
  });

  it('an unknown operation is a 400 answer, not a dynamic call; a non-list argument is refused', async () => {
    const stub = await bound('sl-store-c');
    expect(await stub.smartLayerOp('sl-store-c', 'dropEverything', '[]')).toMatchObject({
      ok: false,
      code: 'UNKNOWN_OP',
      status: 400,
    });
    expect(await stub.smartLayerOp('sl-store-c', 'loadTurns', '{"a":1}')).toMatchObject({
      ok: false,
      code: 'BAD_ARGUMENT',
    });
    expect(SMART_LAYER_OPS).not.toContain('dropEverything');
  });

  it('a store backup export includes sl_audit (the backup reads the live schema)', async () => {
    const stub = await bound('sl-store-d');
    await stub.smartLayerOp(
      'sl-store-d',
      'appendAudit',
      JSON.stringify([
        {
          id: 'a1',
          storeId: 'sl-store-d',
          userId: 'u',
          turnId: 't',
          at: Date.now(),
          releaseId: 'r',
          maskedPrompt: 'p',
          maskedOutput: 'o',
          rails: {},
          toolsOffered: [],
          toolCalls: [],
          outcome: 'answered',
          inputTokens: 1,
          outputTokens: 1,
          model: 'm',
        },
      ])
    );
    const tables = await runInDurableObject(stub, (_i, state) =>
      storeTables(state.storage.sql as never)
    );
    expect(tables).toEqual(expect.arrayContaining(['sl_audit', 'sl_turns', 'sl_approvals']));
  });

  it('the alarm purges rows older than 90 days and keeps newer ones', async () => {
    const stub = await bound('sl-store-e');
    const now = Date.now();
    const t = (id: string, at: number) => ({ ...turn('sl-store-e'), id, at });
    await stub.smartLayerOp(
      'sl-store-e',
      'appendTurn',
      JSON.stringify([t('old', now - 91 * 86_400_000)])
    );
    await stub.smartLayerOp('sl-store-e', 'appendTurn', JSON.stringify([t('new', now - 1000)]));
    await runInDurableObject(stub, async inst => {
      await inst.alarm();
    });
    const r = await stub.smartLayerOp(
      'sl-store-e',
      'loadTurns',
      JSON.stringify(['sl-store-e', 'c1', 10])
    );
    expect(r.ok && (JSON.parse(r.json) as Array<{ id: string }>).map(x => x.id)).toEqual(['new']);
  });
});

// SMART-LAYER-B-1221 (docs/plans/2026-12-21-smart-layer-phase-b.md, gap 1): the 24 h undo window and the owner check, through the engine's own
// `undoApplied` on the REAL StoreDO journal (the engine's unit tests run it on memory storage only).
describe('24 h undo on the real StoreDO journal', () => {
  const T0 = 1_800_000_000_000;
  const DAY = UNDO_WINDOW_MS;
  const ctxAt = (storeId: string, now: number, userId = 'u1') =>
    ({
      product: 'store',
      storeId,
      userId,
      role: 'store_admin',
      locale: 'en',
      now,
      conversationId: 'c',
      releaseId: 'r',
    }) as never;
  const setup = () => {
    const stub = fresh();
    const storage = doStorage((op, args) => inDo(stub, op, args));
    const ran: unknown[] = [];
    const tool = {
      name: 'rename',
      capabilityId: 'product.edit',
      policy: 'preview',
      undo: 'reversible',
      args: { safeParse: (x: unknown) => ({ success: true, data: x }) },
      preview: async () => ({
        summary: { ar: 'a', en: 'a' },
        rows: [],
        affectedCount: 1,
        etag: 'e1',
        payload: null,
      }),
      apply: async () => ({ ok: true, etagAfter: 'e1' }),
    };
    const adapter = {
      product: 'store',
      tools: () => [tool],
      storage,
      registry: () => ({
        caps: new Map([
          [
            'product.edit',
            { id: 'product.edit', status: 'live', policy: 'preview', undo: 'reversible' },
          ],
        ]),
      }),
      controls: async () => ({
        killGlobal: false,
        killProduct: false,
        killedTools: new Set(),
        mode: 'act',
        shadow: false,
      }),
    } as never;
    (tool as { apply: unknown }).apply = async (_c: unknown, a: unknown) => (
      ran.push(a),
      { ok: true, etagAfter: 'e1' }
    );
    return { storage, adapter, ran };
  };
  const journal = (storage: ReturnType<typeof setup>['storage'], storeId = 'S1') =>
    storage.putApplied({
      id: 'ap1',
      storeId,
      previewId: 'pv1',
      userId: 'u1',
      tool: 'rename',
      inverse: { tool: 'rename', args: { back: true } },
      undo: 'reversible',
      etagAfter: 'e1',
      appliedAt: T0,
    } as never);

  it('one millisecond inside the window undoes; the inverse ran once', async () => {
    const { storage, adapter, ran } = setup();
    await journal(storage);
    expect((await undoApplied(adapter, ctxAt('S1', T0 + DAY), 'ap1')).status).toBe('undone');
    expect(ran).toEqual([{ back: true }]);
  });

  it('one millisecond past the window is expired and nothing runs', async () => {
    const { storage, adapter, ran } = setup();
    await journal(storage);
    expect((await undoApplied(adapter, ctxAt('S1', T0 + DAY + 1), 'ap1')).status).toBe('expired');
    expect(ran).toEqual([]);
  });

  it("another store cannot see or undo this store's applied change, and another user in the same store cannot either", async () => {
    const { storage, adapter, ran } = setup();
    await journal(storage);
    expect((await undoApplied(adapter, ctxAt('S2', T0 + 1000), 'ap1')).status).toBe('not_found');
    expect((await undoApplied(adapter, ctxAt('S1', T0 + 1000, 'u2'), 'ap1')).status).toBe(
      'not_found'
    );
    expect(ran).toEqual([]);
    expect((await undoApplied(adapter, ctxAt('S1', T0 + 1000), 'ap1')).status).toBe('undone');
  });
});
