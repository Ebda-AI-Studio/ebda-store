/**
 * The stored turn keeps the engine's safety record (`untrusted`, `toolsOffered`). Rules (docs/smart-layer.md, "When a product takes this version"):
 * two NULLABLE columns with NO default, added expand-only to a table that already exists; 1 / 0 / NULL in, true / false / undefined out, so a turn
 * stored before the record existed reads back as "no record" (the engine treats that as untrusted), never as clean.
 * The engine's own storage contract runs here against real SQLite and on workerd in apps/api/workers-do/smart-layer-storage.test.ts.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { runSmartLayerStorageContract } from '@ebda/shared/smart-layer';
import { doStorage } from '@api/smart-layer/storage-do';
import {
  ensureSmartLayerSchema,
  runSmartLayerOp,
  SMART_LAYER_ADDED_COLUMNS,
} from '../../packages/repo/src/do/smart-layer';
import type { SyncSql } from '../../packages/repo/src/do/sync-sql';
import { nodeJournal } from '../helpers/smart-layer-node-sql';

// the table as it was before the record existed
const OLD_TURNS = `CREATE TABLE sl_turns (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, store_id TEXT NOT NULL, thread_id TEXT NOT NULL,
     user_id TEXT NOT NULL, role TEXT NOT NULL, masked_text TEXT NOT NULL, at INTEGER NOT NULL, release_id TEXT NOT NULL)`;

function oldDatabase() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(OLD_TURNS);
  raw
    .prepare(
      "INSERT INTO sl_turns (id, store_id, thread_id, user_id, role, masked_text, at, release_id) VALUES ('old1', 's1', 'c1', 'u1', 'assistant', 'old answer', 1, 'r')"
    )
    .run();
  const db: SyncSql = {
    all: (q, p) => raw.prepare(q).all(...(p as never[])) as Record<string, unknown>[],
    run: (q, p) => ({ changes: Number(raw.prepare(q).run(...(p as never[])).changes) }),
    transactionSync: fn => fn(),
  };
  return { raw, db };
}
const turn = (over: Record<string, unknown>) => ({
  id: 'x',
  storeId: 's1',
  conversationId: 'c1',
  userId: 'u1',
  role: 'assistant',
  maskedText: 'new answer',
  at: 2,
  releaseId: 'r',
  ...over,
});

describe('the turn table gets the safety record without touching what is there', () => {
  it('adds both columns to an existing table: nullable, no default, and running it again changes nothing', () => {
    const { db } = oldDatabase();
    ensureSmartLayerSchema(db);
    ensureSmartLayerSchema(db);
    const cols = db.all('PRAGMA table_info(sl_turns)', []);
    for (const [table, column] of SMART_LAYER_ADDED_COLUMNS) {
      expect(table).toBe('sl_turns');
      const c = cols.find(x => x.name === column)!;
      expect(c, column).toBeDefined();
      expect(c.notnull, `${column} is nullable`).toBe(0);
      expect(c.dflt_value, `${column} has no default`).toBeNull();
    }
    expect(cols.filter(x => x.name === 'untrusted')).toHaveLength(1);
  });
  it('a chat stored before the change reads back with NO record (undefined, never false), and keeps its text', () => {
    const { db } = oldDatabase();
    ensureSmartLayerSchema(db);
    const [t] = runSmartLayerOp(db, 'loadTurns', ['s1', 'c1', 10]) as Array<
      Record<string, unknown>
    >;
    expect(t).toMatchObject({ id: 'old1', maskedText: 'old answer' });
    expect('untrusted' in t!).toBe(false);
    expect('toolsOffered' in t!).toBe(false);
  });
  it('1, 0 and NULL come back as true, false and no record; a missing field is stored as NULL, not 0', () => {
    const { db, raw } = oldDatabase();
    ensureSmartLayerSchema(db);
    runSmartLayerOp(db, 'appendTurn', [
      turn({ id: 'a', untrusted: true, toolsOffered: ['p', 'q'] }),
    ]);
    runSmartLayerOp(db, 'appendTurn', [turn({ id: 'b', untrusted: false, toolsOffered: [] })]);
    runSmartLayerOp(db, 'appendTurn', [turn({ id: 'c' })]);
    const got = Object.fromEntries(
      (runSmartLayerOp(db, 'loadTurns', ['s1', 'c1', 10]) as Array<Record<string, unknown>>).map(
        t => [t.id as string, t]
      )
    );
    expect(got.a).toMatchObject({ untrusted: true, toolsOffered: ['p', 'q'] });
    expect(got.b).toMatchObject({ untrusted: false, toolsOffered: [] });
    expect('untrusted' in got.c!).toBe(false);
    const stored = raw
      .prepare("SELECT untrusted, tools_offered FROM sl_turns WHERE id = 'c'")
      .get() as {
      untrusted: unknown;
      tools_offered: unknown;
    };
    expect(stored.untrusted).toBeNull();
    expect(stored.tools_offered).toBeNull();
  });
});

// the engine's executable storage contract (it fails a storage that drops the fields or reads a missing one as clean) against real SQLite
const enc = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as unknown;
runSmartLayerStorageContract(
  () => {
    const { db } = nodeJournal();
    return doStorage(async (op, args) => enc(runSmartLayerOp(db, op, args)));
  },
  {
    describe,
    it,
    expect: v => ({
      toBe: x => expect(v).toBe(x),
      toEqual: x => expect(v).toEqual(x),
      toBeNull: () => expect(v).toBeNull(),
      toBeGreaterThan: x => expect(v as number).toBeGreaterThan(x),
    }),
  }
);
