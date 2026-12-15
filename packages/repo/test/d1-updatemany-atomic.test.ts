/**
 * The prisma-lite D1 `updateMany` is ONE conditional statement, so it can be used as a compare-and-set. It used to be a SELECT of the
 * matching keys and then an `UPDATE ... WHERE id = ?` per key, with no predicate in the write: a row whose status changed between the
 * two statements was updated anyway (a reject overwriting an approval that had taken the claim in between).
 *
 * The interleave is made exact: the async D1 wrapper runs a hook just BEFORE the first write statement reaches the database, and the
 * hook changes the row the way a concurrent request would. Real platform migration on node:sqlite (same rig as d1-client.test.ts);
 * the workerd twin on the real D1 is apps/api/workers-do/prisma-lite-updatemany-atomic-d1.test.ts.
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createD1Client, type D1Like } from '../src/prisma-lite/d1';
import { META } from './diff-harness';

const SQL = ['0001_init.sql', '0002_invariants.sql']
  .map(f =>
    fs.readFileSync(new URL(`../../cf-schema/migrations/platform/${f}`, import.meta.url), 'utf8')
  )
  .join('\n');

function rig() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SQL);
  const log: string[] = [];
  const hook: { beforeWrite: null | (() => void) } = { beforeWrite: null };
  const d1: D1Like = {
    prepare: sql => ({
      bind: (...v) => {
        const exec = async () => {
          await Promise.resolve(); // genuinely asynchronous
          log.push(sql);
          if (/^\s*select/i.test(sql))
            return { results: db.prepare(sql).all(...(v as never[])) as never[] };
          const fire = hook.beforeWrite;
          hook.beforeWrite = null; // once, before the FIRST write statement
          fire?.();
          const r = db.prepare(sql).run(...(v as never[]));
          return { meta: { changes: Number(r.changes) } };
        };
        return { all: exec as never, run: exec as never };
      },
    }),
  };
  return { db, log, hook, client: createD1Client(META, d1) };
}
const writes = (log: string[]) => log.filter(s => !/^\s*select/i.test(s));
const plan = (code: string, sort = 1) => ({
  code,
  nameEn: code,
  nameAr: code,
  limits: { maxStores: 3 },
  featureTier: 'professional' as const,
  sort,
});
const sortOf = (db: DatabaseSync, code: string) =>
  (db.prepare('SELECT sort FROM plans WHERE code = ?').get(code) as { sort: number }).sort;

describe('prisma-lite D1 updateMany is one conditional statement', () => {
  it('writes with ONE statement that carries the whole predicate, and counts changes()', async () => {
    const { client, log, db } = rig();
    await client.plan.create({ data: plan('a', 1) });
    await client.plan.create({ data: plan('b', 1) });
    await client.plan.create({ data: plan('c', 2) });
    log.length = 0;
    const out = await client.plan.updateMany({ where: { sort: 1 }, data: { sort: 7 } });
    expect(out).toEqual({ count: 2 });
    const w = writes(log);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/^\s*UPDATE "plans" AS t0 SET .* WHERE .*sort/i);
    expect(sortOf(db, 'a')).toBe(7);
    expect(sortOf(db, 'c')).toBe(2);
  });

  it('INTERLEAVE: a row that stops matching between the match and the write is NOT updated (count 0)', async () => {
    const { client, db, hook } = rig();
    await client.plan.create({ data: plan('x', 1) });
    // a concurrent request moves the row out of the predicate just before the write lands
    hook.beforeWrite = () => db.exec("UPDATE plans SET sort = 9 WHERE code = 'x'");
    const out = await client.plan.updateMany({
      where: { code: 'x', sort: 1 },
      data: { sort: 2 },
    });
    expect(hook.beforeWrite).toBeNull(); // the hook really ran, before the write
    expect(out).toEqual({ count: 0 });
    expect(sortOf(db, 'x')).toBe(9); // the concurrent change stands: nothing was overwritten
  });

  it('no match is count 0; operators and the updated-at stamp still apply', async () => {
    const { client, db } = rig();
    await client.plan.create({ data: plan('p', 1) });
    expect(await client.plan.updateMany({ where: { code: 'nope' }, data: { sort: 3 } })).toEqual({
      count: 0,
    });
    expect(
      await client.plan.updateMany({ where: { code: 'p' }, data: { sort: { increment: 4 } } })
    ).toEqual({ count: 1 });
    expect(sortOf(db, 'p')).toBe(5);
  });

  it('deleteMany is ONE statement that carries the whole predicate, and counts changes()', async () => {
    const { client, log, db } = rig();
    await client.plan.create({ data: plan('d1', 1) });
    await client.plan.create({ data: plan('d2', 1) });
    await client.plan.create({ data: plan('d3', 2) });
    log.length = 0;
    expect(await client.plan.deleteMany({ where: { sort: 1 } })).toEqual({ count: 2 });
    const w = writes(log);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/^\s*DELETE FROM "plans" AS t0 WHERE .*sort/i);
    expect((db.prepare('SELECT COUNT(*) n FROM plans').get() as { n: number }).n).toBe(1);
    expect(await client.plan.deleteMany({ where: { code: 'nope' } })).toEqual({ count: 0 });
  });

  it('INTERLEAVE (delete): a row that stops matching between the match and the delete is NOT deleted (count 0)', async () => {
    const { client, db, hook } = rig();
    await client.plan.create({ data: plan('y', 1) });
    hook.beforeWrite = () => db.exec("UPDATE plans SET sort = 9 WHERE code = 'y'");
    const out = await client.plan.deleteMany({ where: { code: 'y', sort: 1 } });
    expect(hook.beforeWrite).toBeNull(); // the hook really ran, before the delete
    expect(out).toEqual({ count: 0 });
    expect(sortOf(db, 'y')).toBe(9); // still there
  });

  it('data with nothing to set still counts the rows that match', async () => {
    const { client } = rig();
    await client.plan.create({ data: plan('q', 1) });
    expect(await client.plan.updateMany({ where: { code: 'q' }, data: {} })).toEqual({ count: 1 });
    expect(await client.plan.updateMany({ where: { code: 'zz' }, data: {} })).toEqual({ count: 0 });
  });
});
