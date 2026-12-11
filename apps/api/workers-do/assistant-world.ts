/**
 * A store with ONE recognisable record of every kind, on the real StoreDO and the real platform D1: every table gets two rows (more for the tables in ROWS) whose names, titles and codes are unique
 * words. The assistant's card tests then run the real tools over the real services and can ask "is the NAME of what this id points at on the card?".
 * The rows come from the live schema (PRAGMA), so a new table or column needs no edit here unless it has a rule of its own (see `FIXED`).
 */
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
export const T0 = Date.UTC(2026, 10, 1);
const hex = (s: string): string => {
  let h = 0x811c9dc5;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
};
/** The id of row `i` of a table: a real uuid, so every validator on the way accepts it. */
export const idOf = (table: string, i = 1): string =>
  `${hex(table)}-0000-4000-8000-${hex(`${table}${i}`)}${String(i).padStart(4, '0')}`;
/** The unique word stored in a name-like column of row `i`. */
export const wordOf = (table: string, column: string, i = 1): string =>
  `W${hex(`${table}.${column}.${i}`)}`;

/** Tables with more than two rows: the pairs of different records that share one name (assistant-card-cases.ts PAIRS). */
const ROWS: Record<string, number> = {
  products: 17,
  product_variants: 8,
  categories: 6,
  store_locations: 6,
  promotions: 6,
  shipping_area_rates: 6,
};

type Col = { name: string; type: string; notnull: number; dflt_value: unknown; pk: number };
type Run = (sql: string, ...b: unknown[]) => Promise<Array<Record<string, unknown>>>;
const NAMEY =
  /(^|_)(name|title|code|label|subject|slug|sku|question|text|comment|number|area|description)(_ar|_en)?$/;
/** Columns whose value has a meaning of its own (a status, an amount the tool checks, a JSON shape). */
export type Fixed = Record<string, Record<string, unknown | ((i: number) => unknown)>>;

async function fill(run: Run, storeId: string, fixed: Fixed, skip: RegExp): Promise<string[]> {
  const problems: string[] = [];
  const tables = (
    await run("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name")
  ).filter(t => !skip.test(String(t.name)));
  const known = new Set(tables.map(t => String(t.name)));
  const target = (col: string): string | null => {
    const stem = col.replace(/_id$/, '');
    for (const c of [`${stem}s`, `${stem}es`, stem.replace(/y$/, 'ies')])
      if (known.has(c)) return c;
    const last = stem.split('_').pop()!;
    return known.has(`${last}s`) ? `${last}s` : null;
  };
  for (const t of tables) {
    const table = String(t.name);
    const cols = (await run(`PRAGMA table_info("${table}")`)) as unknown as Col[];
    const fks = new Map(
      (await run(`PRAGMA foreign_key_list("${table}")`)).map(f => [String(f.from), String(f.table)])
    );
    for (let i = 1; i <= (ROWS[table] ?? 2); i++) {
      const values: Record<string, unknown> = {};
      for (const c of cols) {
        const own = fixed[table]?.[c.name];
        if (own !== undefined) {
          values[c.name] = typeof own === 'function' ? (own as (i: number) => unknown)(i) : own;
          continue;
        }
        const json = String(t.sql).includes(`json_type("${c.name}") = 'array'`)
          ? '[]'
          : String(t.sql).includes(`json_valid("${c.name}")`)
            ? '{}'
            : null;
        if (json && c.notnull && c.dflt_value === null) {
          values[c.name] = json;
          continue;
        }
        if (json) continue;
        const check = new RegExp(`"?${c.name}"? IN \\('([^']+)'`).exec(String(t.sql));
        if (c.name === 'id' && c.pk) values.id = /INT/i.test(c.type) ? i : idOf(table, i);
        else if (c.name === 'store_id') values.store_id = storeId;
        else if (fks.has(c.name))
          values[c.name] =
            c.notnull || /product|order|customer|user/.test(c.name)
              ? idOf(fks.get(c.name)!, ((i - 1) % (ROWS[fks.get(c.name)!] ?? 2)) + 1)
              : null;
        else if (
          c.name.endsWith('_id') &&
          (c.notnull ||
            /^(product|order|customer|user|variant|warehouse|supplier)_id$/.test(c.name))
        )
          values[c.name] = idOf(target(c.name) ?? c.name, i);
        else if (NAMEY.test(c.name) && /TEXT/i.test(c.type) && !check && c.dflt_value === null)
          values[c.name] = wordOf(table, c.name, i);
        else if (c.name === 'deleted_at') continue;
        else if (c.notnull && c.dflt_value === null) {
          if (check) values[c.name] = check[1];
          else if (/_at$|date/.test(c.name) && /INT/i.test(c.type)) values[c.name] = T0 + i;
          else if (/INT|REAL|NUM/i.test(c.type)) values[c.name] = 7000 + i;
          else if (/json|settings|data|address|blocks|config|payload|rows|columns/.test(c.name))
            values[c.name] = '{}';
          else values[c.name] = wordOf(table, c.name, i);
        }
      }
      const keys = Object.keys(values);
      try {
        // a second pass only adds what is missing: replacing a parent would delete its children
        if (values.id && (await run(`SELECT 1 FROM "${table}" WHERE id = ?`, values.id)).length)
          continue;
        await run(
          `INSERT OR REPLACE INTO "${table}" (${keys.map(k => `"${k}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
          ...keys.map(k => values[k] ?? null)
        );
      } catch (err) {
        problems.push(`${table}#${i}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return problems;
}

const doOf = (storeId: string) => e.STORE_DO.get(e.STORE_DO.idFromName(storeId));
const doSql =
  (storeId: string): Run =>
  (sql, ...b) =>
    runInDurableObject(doOf(storeId), (_i, s) =>
      JSON.parse(JSON.stringify(s.storage.sql.exec(sql, ...b).toArray()))
    );
/** Reads the seeded store directly (the test checks that a pair really is two records with one name). */
// pq-allow(unused-export): imported by assistant-card-shows-every-value.test.ts
export const readStore = (storeId: string, sql: string, ...b: unknown[]) =>
  doSql(storeId)(sql, ...b);
const d1Sql: Run = async (sql, ...b) =>
  (
    await e.PLATFORM_DB.prepare(sql)
      .bind(...b)
      .all()
  ).results as Array<Record<string, unknown>>;

/** Seeds both databases; returns the tables that could not be seeded (a tool that needs one fails its own check, so nothing is skipped in silence). */
// pq-allow(unused-export): imported by assistant-card-shows-every-value.test.ts
export async function seedWorld(storeId: string, fixed: Fixed): Promise<string[]> {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  const owner = idOf('users', 1);
  await d1Sql(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?2, ?3, 'do', 'active', ?4, ?4)",
    storeId,
    `s-${storeId.slice(0, 8)}`,
    owner,
    T0
  );
  await doOf(storeId).seed({
    products: [],
    store: {
      id: storeId,
      slug: `s-${storeId.slice(0, 8)}`,
      name: 'Shop',
      currency: 'EGP',
      ownerId: owner,
      createdAt: T0,
      updatedAt: T0,
    },
  } as never);
  const internal =
    /^(sqlite_|_cf|d1_|sl_|__)|_fts|^(stores?|store_meta|meta|entity_index|outbox|.*_shadow)$/;
  // D1 defers foreign keys per statement only: the parents of a child row are created by table order, the rest is retried once
  const first = await fill(d1Sql, storeId, fixed, internal);
  const platform = first.length ? await fill(d1Sql, storeId, fixed, internal) : first;
  const run = doSql(storeId);
  await fill(run, storeId, fixed, internal);
  await fill(run, storeId, fixed, internal);
  const store = await fill(run, storeId, fixed, internal);
  return [...platform.map(p => `d1 ${p}`), ...store.map(p => `do ${p}`)];
}
