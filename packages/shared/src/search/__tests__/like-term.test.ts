import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { likeTerm } from '../like-term';

type LikeOp = Parameters<typeof likeTerm>[1];

// `likeTerm` is the one place a typed term becomes SQL. It must answer EXACTLY the rows that contain / start / end with the term,
// for a short term (LIKE) and a long one (instr/substr) alike, and no statement may carry a LIKE pattern over 50 bytes.
const AR = 'ع'.repeat(30);
const rows = [
  AR,
  'x' + AR.slice(1),
  AR.slice(0, 29), // one letter short of the term
  `${AR} وسط`,
  `قبل ${AR}`,
  `100% off_${'z'.repeat(40)}\\`,
  `100 off ${'z'.repeat(40)}`,
  `Mixed CASE ${'Ab'.repeat(30)}`,
  '',
];
const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
rows.forEach((v, i) => db.prepare('INSERT INTO t (id, v) VALUES (?, ?)').run(i, v));
db.exec('INSERT INTO t (id, v) VALUES (100, NULL)');

const ref = (op: LikeOp, term: string, caseSensitive: boolean) => {
  const f = (s: string) => (caseSensitive ? s : s.replace(/[A-Z]/g, c => c.toLowerCase()));
  return rows
    .map((v, i) => [v, i] as const)
    .filter(([v]) =>
      op === 'contains'
        ? f(v).includes(f(term))
        : op === 'startsWith'
          ? f(v).startsWith(f(term))
          : f(v).endsWith(f(term))
    )
    .map(([, i]) => i);
};
const run = (op: LikeOp, term: string, caseSensitive: boolean) => {
  const t = likeTerm('v', op, term, { caseSensitive });
  // the real rule: no LIKE pattern over 50 bytes ever reaches SQLite (workerd throws), whatever the term
  if (/\bLIKE\b/.test(t.sql))
    expect(Buffer.byteLength(String(t.params[0]))).toBeLessThanOrEqual(50);
  return (
    db
      .prepare(`SELECT id FROM t WHERE ${t.sql} AND id < 100 ORDER BY id`)
      .all(...(t.params as never[])) as Array<{
      id: number;
    }>
  ).map(r => r.id);
};

describe('likeTerm', () => {
  const terms = [
    'ع'.repeat(5),
    'ع'.repeat(23),
    'ع'.repeat(24),
    'ع'.repeat(25),
    AR,
    `100% off_${'z'.repeat(40)}\\`,
    '100%',
    '%',
    '_',
    '\\',
    'z'.repeat(45),
    'ab'.repeat(30),
    'AB'.repeat(30),
    'قبل ' + AR,
  ];
  for (const op of ['contains', 'startsWith', 'endsWith'] as const)
    for (const cs of [false, true])
      it(`${op}, ${cs ? 'exact case' : 'ASCII-insensitive'}: same rows as a plain substring test, every term length`, () => {
        for (const term of terms)
          expect(run(op, term, cs), `${op} ${term}`).toEqual(ref(op, term, cs));
      });

  it('a pattern that fits keeps LIKE; one over the limit uses no pattern at all', () => {
    expect(likeTerm('v', 'contains', 'ع'.repeat(24)).sql).toContain('LIKE');
    const long = likeTerm('v', 'contains', 'ع'.repeat(25));
    expect(long.sql).not.toContain('LIKE');
    expect(long.params).toEqual(['ع'.repeat(25)]);
  });
  it('escapes count toward the limit: 25 percent signs escape to 50 bytes plus two wildcards', () => {
    expect(likeTerm('v', 'contains', '%'.repeat(25)).sql).not.toContain('LIKE');
    expect(likeTerm('v', 'contains', '%'.repeat(24)).sql).toContain('LIKE');
  });
  it('an empty term matches every non-null row, as before', () => {
    expect(run('contains', '', false)).toEqual(rows.map((_, i) => i));
  });
});
