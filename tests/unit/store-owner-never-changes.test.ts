/**
 * Enforcer for the owner-deletion rule "a pending deletion is voided when the owner changes" (Ruling STORE-LIFECYCLE-1, #772 review).
 *
 * The execution-time check (`store.ownerId !== request.requestedBy` voids the request) cannot see an A -> B -> A transfer: after the
 * round trip the owner is the requester again. So the void must be written AT the transfer. Today NO code path changes a store's owner
 * after it is created (the owner is written once, by the store creation, in `store_profile` and the D1 `stores` directory row), so that
 * round trip cannot happen. The day a transfer path is added, this test fails until its author (1) makes that path void a pending
 * deletion request in the SAME step and (2) adds the path to ALLOWED below with a test that proves it.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '../..');
const DIRS = ['apps/api/src', 'packages/repo/src'];
/** Files allowed to UPDATE a store's owner, each with the test that proves it voids a pending deletion. Empty today. */
const ALLOWED: Record<string, string> = {};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === '__tests__' || f === 'node_modules' ? [] : files(p);
    return /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
  });
}

/** SQL that UPDATEs the owner of a store, and ORM writes that put `ownerId` in the data of a store update. */
const SQL_OWNER_UPDATE = /UPDATE\s+["`]?(?:stores|store_profile)["`]?\s+SET[^;`'"]*\bowner_id\b/is;
const ORM_OWNER_UPDATE =
  /\b(?:store|storeProfile)\.(?:update|updateMany|upsert)\(\s*\{[\s\S]{0,300}?\bdata:\s*\{[^}]*\bownerId\b/;

describe('no code path changes a store owner without voiding a pending deletion', () => {
  it('the scanner sees an owner update (self-test)', () => {
    expect(SQL_OWNER_UPDATE.test("UPDATE stores SET owner_id = 'x' WHERE id = ?1")).toBe(true);
    expect(SQL_OWNER_UPDATE.test('UPDATE store_profile SET owner_id = ?')).toBe(true);
    expect(SQL_OWNER_UPDATE.test("INSERT INTO store_profile (owner_id) VALUES ('x')")).toBe(false);
    expect(SQL_OWNER_UPDATE.test('SELECT id FROM stores WHERE owner_id = ?1')).toBe(false);
    expect(ORM_OWNER_UPDATE.test('store.update({ where: { id }, data: { ownerId: next } })')).toBe(
      true
    );
    expect(ORM_OWNER_UPDATE.test('store.update({ where: { id }, data: { name } })')).toBe(false);
  });

  it('only the allowed files write a store owner after creation (today: none exist)', () => {
    const hits: string[] = [];
    for (const d of DIRS)
      for (const p of files(join(ROOT, d))) {
        const src = readFileSync(p, 'utf8');
        if (SQL_OWNER_UPDATE.test(src) || ORM_OWNER_UPDATE.test(src)) hits.push(relative(ROOT, p));
      }
    expect(
      hits.filter(h => !(h in ALLOWED)),
      'a store-owner change must void a pending deletion request in the same step (see the header)'
    ).toEqual([]);
    expect(Object.keys(ALLOWED).filter(a => !hits.includes(a))).toEqual([]);
  });
});
