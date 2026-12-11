// Ruling LIKE-LONG-1: a contains / startsWith / endsWith filter whose LIKE pattern would pass 50 bytes (workerd throws) must not
// reach SQLite as a LIKE at all, for EVERY String column of EVERY store-DO model, and must still answer the true rows.
import { describe, expect, it } from 'vitest';
import { META, openSqlite } from './diff-harness';
import { createPrismaLite } from '../src/prisma-lite/client';
import { nodeSqlRunner } from './node-sql';

const AR = (n: number) => 'ع'.repeat(n);
function setup() {
  const db = openSqlite();
  const seen: string[] = [];
  const base = nodeSqlRunner(db);
  const runner = {
    ...base,
    all: (sql: string, p: unknown[]) => (seen.push(sql), base.all(sql, p)),
    run: base.run,
  };
  return { db, seen, lite: createPrismaLite(META, runner, 'store-do', { unscoped: true }) as any };
}

describe('prisma-lite: long search terms', () => {
  it('no String column of any store-DO model compiles a long term to a LIKE', async () => {
    const { lite, seen } = setup();
    const models = Object.entries((META as any).models as Record<string, any>).filter(
      ([, m]) => m.db === 'store-do'
    );
    let ran = 0;
    for (const [name, m] of models) {
      const d = lite[name.charAt(0).toLowerCase() + name.slice(1)];
      if (!d) continue;
      for (const [fname, f] of Object.entries(m.fields as Record<string, any>)) {
        if (f.kind !== 'scalar' || f.type !== 'String' || f.list) continue;
        for (const op of ['contains', 'startsWith', 'endsWith'])
          for (const mode of [undefined, 'insensitive']) {
            seen.length = 0;
            await d.findMany({
              where: { [fname]: { [op]: AR(60), ...(mode ? { mode } : {}) } },
              take: 1,
            });
            ran++;
            expect(seen.join('\n'), `${name}.${fname} ${op} ${mode ?? ''}`).not.toMatch(/\bLIKE\b/);
          }
      }
    }
    expect(ran).toBeGreaterThan(500);
  });

  it('a short term keeps its LIKE (unchanged SQL), and the borderline is 50 bytes', async () => {
    const { lite, seen } = setup();
    await lite.product.findMany({ where: { name: { contains: AR(24) } }, take: 1 }); // 24*2 + 2 wildcards = 50
    expect(seen.join('\n')).toMatch(/LIKE/);
    seen.length = 0;
    await lite.product.findMany({ where: { name: { contains: AR(25) } }, take: 1 });
    expect(seen.join('\n')).not.toMatch(/LIKE/);
  });

  it('a long term finds exactly the rows that hold it, in both modes and all three operators', async () => {
    const { db, lite } = setup();
    const term = `${AR(20)}Ab${AR(20)}`;
    const names = [
      term,
      `x${term}`,
      `${term}x`,
      `${AR(20)}ab${AR(20)}`,
      `${AR(20)}Ab${AR(19)}`,
      'other',
    ];
    names.forEach((n, i) =>
      db.exec(
        `INSERT INTO products (id, store_id, name, slug, price) VALUES ('p${i}','s1','${n}','s${i}',1)`
      )
    );
    const ids = async (f: object) =>
      (
        (await lite.product.findMany({
          where: { name: f },
          select: { id: true },
          orderBy: { id: 'asc' },
        })) as Array<{ id: string }>
      ).map(r => r.id);
    expect(await ids({ contains: term })).toEqual(['p0', 'p1', 'p2']);
    expect(await ids({ startsWith: term })).toEqual(['p0', 'p2']);
    expect(await ids({ endsWith: term })).toEqual(['p0', 'p1']);
    expect(await ids({ contains: term, mode: 'insensitive' })).toEqual(['p0', 'p1', 'p2', 'p3']);
    expect(await ids({ startsWith: term, mode: 'insensitive' })).toEqual(['p0', 'p2', 'p3']);
    expect(await ids({ endsWith: term, mode: 'insensitive' })).toEqual(['p0', 'p1', 'p3']);
  });
});
