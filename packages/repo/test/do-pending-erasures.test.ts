// The stuck-closure sweep's DO side: only accounts with a ledger row AND an unerased sign-in record, past the min age and backoff.
import { describe, expect, it, vi } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import {
  ensureCustomerAuthSchema,
  pendingErasures,
  pendingErasureCount,
  noteErasureRetry,
  eraseCustomer,
} from '../src/do/customer-auth';
import { ERASURE_LEDGER_DDL } from '../src/do/erase-shopper';

vi.mock('@ebda/shared', async () => await import('../../shared/src/region'));
const H = 3_600_000;
const NOW = 1_800_000_000_000;

function setup() {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureCustomerAuthSchema(db);
  raw.exec(ERASURE_LEDGER_DDL);
  const user = (id: string, erasedAt: number | null) =>
    raw
      .prepare(
        `INSERT INTO _cauth_users (id, email, password_hash, first_name, last_name, created_at, updated_at, erased_at) VALUES (?, ?, 'h', 'A', 'B', 1, 1, ?)`
      )
      .run(id, `${id}@x.test`, erasedAt);
  const ledger = (id: string, createdAt: number) =>
    raw
      .prepare(
        `INSERT INTO erasure_ledger (user_id, store_id, scope, created_at) VALUES (?, 's1', '{}', ?)`
      )
      .run(id, createdAt);
  const status = () =>
    (pendingErasures(db, { limit: 50 }, NOW) as { data: Array<{ userId: string; status: string }> })
      .data;
  const ids = () =>
    (pendingErasures(db, { limit: 50 }, NOW) as { data: Array<{ userId: string }> }).data.map(
      r => r.userId
    );
  return { db, raw, user, ledger, ids, status };
}

describe('pendingErasures / noteErasureRetry', () => {
  it('reports the account status so the sweep can lock a still-active one', () => {
    const t = setup();
    t.user('live', null);
    t.ledger('live', NOW - H);
    t.user('locked', null);
    t.ledger('locked', NOW - H);
    t.raw.prepare(`UPDATE _cauth_users SET status = 'inactive' WHERE id = 'locked'`).run();
    expect(Object.fromEntries(t.status().map(r => [r.userId, r.status]))).toEqual({
      live: 'active',
      locked: 'inactive',
    });
  });
  it('lists only a ledgered, unerased, old-enough account', () => {
    const t = setup();
    t.user('stuck', null);
    t.ledger('stuck', NOW - H);
    t.user('done', NOW - H);
    t.ledger('done', NOW - H);
    t.user('fresh', null);
    t.ledger('fresh', NOW - 60_000);
    t.user('noLedger', null);
    expect(t.ids()).toEqual(['stuck']);
    expect(pendingErasureCount(t.db, {}, NOW)).toEqual({ ok: true, data: 1 });
  });
  it('backs off after a failed try (1h, then 2h) and drops out once it succeeds', () => {
    const t = setup();
    t.user('u', null);
    t.ledger('u', NOW - 5 * H);
    expect(noteErasureRetry(t.db, { userId: 'u', ok: false }, NOW)).toEqual({
      ok: true,
      data: { tries: 1 },
    });
    expect(t.ids()).toEqual([]);
    expect(
      (pendingErasures(t.db, { limit: 5 }, NOW + H + 1) as never as { data: unknown[] }).data
    ).toHaveLength(1);
    expect(noteErasureRetry(t.db, { userId: 'u', ok: false }, NOW + H + 1)).toEqual({
      ok: true,
      data: { tries: 2 },
    });
    expect(
      (pendingErasures(t.db, { limit: 5 }, NOW + 2 * H) as never as { data: unknown[] }).data
    ).toHaveLength(0);
    noteErasureRetry(t.db, { userId: 'u', ok: true }, NOW + 4 * H);
    expect(
      (pendingErasures(t.db, { limit: 5 }, NOW + 4 * H) as never as { data: unknown[] }).data
    ).toHaveLength(1);
  });
  const retryRows = (t: ReturnType<typeof setup>, id: string) =>
    t.raw.prepare('SELECT user_id FROM erasure_retry WHERE user_id = ?').all(id).length;
  it('a failed erasure keeps its retry row (the sweep still backs off and retries)', () => {
    const t = setup();
    t.user('u', null);
    t.ledger('u', NOW - 5 * H);
    noteErasureRetry(t.db, { userId: 'u', ok: false }, NOW);
    eraseCustomer(t.db, { userId: 'nobody-else' }, NOW); // an erase that finds no account touches nothing
    expect(retryRows(t, 'u')).toBe(1);
  });
  it('a failure noted after the sign-in record was erased leaves no row behind', () => {
    const t = setup();
    t.user('u', NOW - H);
    expect(noteErasureRetry(t.db, { userId: 'u', ok: false }, NOW)).toEqual({
      ok: true,
      data: { tries: 0 },
    });
    expect(retryRows(t, 'u')).toBe(0);
  });
  it('sweep path: a retry row is gone once the erasure lands (and the success note is a no-op)', () => {
    const t = setup();
    t.user('u', null);
    t.ledger('u', NOW - 5 * H);
    noteErasureRetry(t.db, { userId: 'u', ok: false }, NOW);
    expect(eraseCustomer(t.db, { userId: 'u' }, NOW + 2 * H)).toMatchObject({ ok: true });
    expect(retryRows(t, 'u')).toBe(0);
    noteErasureRetry(t.db, { userId: 'u', ok: true }, NOW + 2 * H);
    expect(retryRows(t, 'u')).toBe(0);
  });
  it('manual path: erasing WITHOUT the sweep success note leaves no retry row, and only that subject loses its row', () => {
    const t = setup();
    for (const id of ['u', 'other']) {
      t.user(id, null);
      t.ledger(id, NOW - 5 * H);
      noteErasureRetry(t.db, { userId: id, ok: false }, NOW);
    }
    eraseCustomer(t.db, { userId: 'u' }, NOW + 2 * H);
    eraseCustomer(t.db, { userId: 'u' }, NOW + 3 * H); // idempotent
    expect(retryRows(t, 'u')).toBe(0);
    expect(retryRows(t, 'other')).toBe(1);
  });
  it('an erasure on a DO that never created the retry table does not fail', () => {
    const t = setup();
    t.user('u', null);
    expect(eraseCustomer(t.db, { userId: 'u' }, NOW)).toMatchObject({ ok: true });
  });
});
