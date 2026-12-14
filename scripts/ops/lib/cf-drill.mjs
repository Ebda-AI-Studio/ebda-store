// Restore drill (Ruling NZ-BACKUP-1): prove a backup can be turned back into a working store, not only that counts match.
// Pure orchestration over injected targets so the unit tests and the weekly fixture drill share it with the real drill.
import { TableDigest } from '../../../packages/cf-migrate/src/canon.mjs';
import {
  DERIVED_QUEUE_TABLES,
  DO_MOVED_TABLES,
  fetchBackupSet,
  IDENTITY_ARTIFACT,
  parseStoreDump,
  compareTables,
} from './cf-backup.mjs';

export const IMPORT_PAGE_ROWS = 1000;

const ANSI = /\x1b\[[0-9;]*m/g;
// Only these end the wait for the local worker early. A bare "[ERROR]" line is NOT one of them: wrangler logs benign errors (a request
// that reaches a removed Postgres path, optional bindings) while the Worker still serves.
const FATAL_BOOT =
  /Build failed|Could not resolve|The Workers runtime failed to start|Uncaught \w*Error|EADDRINUSE|address already in use/;
/** The fatal boot line in a wrangler dev log, or null. */
export function fatalBootLine(logText) {
  const m = FATAL_BOOT.exec(String(logText).replace(ANSI, ''));
  return m ? m[0] : null;
}

/** The drill only ever writes to a loopback worker. A remote URL is a misuse, not an option. */
export function assertLoopback(url) {
  const h = new URL(url).hostname;
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(h))
    throw new Error(`refusing ${url}: the restore drill writes only to a local worker`);
}

/**
 * Table replay order, parents first, from the target's own schema (GET __fks). Ties by name. A self-referencing table is no
 * obstacle between tables (its parent is itself); a cycle between tables would be replayed last and reported by __verify.
 */
export function replayOrder(names, fks) {
  const set = new Set(names);
  const done = new Set();
  const order = [];
  while (order.length < names.length) {
    const rest = names.filter(n => !done.has(n)).sort();
    const ready = rest.filter(n =>
      (fks?.[n]?.parents ?? []).filter(p => set.has(p)).every(p => done.has(p))
    );
    for (const n of ready.length ? ready : rest.slice(0, 1)) (done.add(n), order.push(n));
  }
  return order;
}

export const DO_FLAGS_RESIDUE =
  'the import leaves one do_flags.gold_reprice=0 row the backup did not have (coverage.mjs store-do:do_flags: flags-down); every backup flag is verified by digest';
/** Count + digest of the backup's do_flags rows PLUS exactly ['gold_reprice', 0] (the one row the __import leaves behind). Exact, same rule as
 * cf-migrate coverage.mjs: a flipped closed flag, gold_reprice=1 or any other extra row changes the digest and fails. */
export async function doFlagsWithResidueDigest(dump) {
  const t = dump.find(x => x.table === 'do_flags');
  const columns = t?.columns ?? ['name', 'value'];
  const pk = t?.pk ?? ['name'];
  const at = columns.indexOf('name');
  const rows = [...(t?.rows ?? [])];
  if (rows.some(r => r[at] === 'gold_reprice')) return null; // the backup carries its own: no residue exists, the plain compare applies
  const row = columns.map(c => (c === 'name' ? 'gold_reprice' : c === 'value' ? 0 : null));
  const d = new TableDigest();
  for (const r of [...rows, row]) await d.add(columns, r, pk);
  return d.finish();
}
/**
 * THE one compare of a restored StoreDO against its manifest entry (the weekly drill AND restore-store-do.mjs use it, so both say the same
 * thing on the same data). Derived queue tables are exempt; do_flags may ALSO equal backup + gold_reprice=0 exactly.
 */
export async function compareRestoredStore(entryTables, got, dump, moved = new Set()) {
  const want = Object.fromEntries(Object.entries(entryTables).filter(([t]) => !moved.has(t)));
  const cmp = compareTables(want, got, { exempt: DERIVED_QUEUE_TABLES });
  const out = [];
  for (const c of cmp) {
    if (c.table === 'do_flags' && !c.ok) {
      const alt = await doFlagsWithResidueDigest(dump);
      const g = got.do_flags;
      if (alt && g && g.count === alt.count && g.digest === alt.digest) {
        out.push({ ...c, ok: true, exempt: DO_FLAGS_RESIDUE });
        continue;
      }
    }
    out.push(c);
  }
  return out;
}

/** Rows of a self-referencing table so that a row's parent row precedes it (page boundaries cannot defer a foreign key). */
export function orderSelfRefRows(columns, pk, rows, self) {
  if (!self?.length || pk.length !== 1) return rows;
  const idx = c => columns.indexOf(c);
  const keyAt = idx(pk[0]);
  const byKey = new Map(rows.map(r => [String(r[keyAt]), r]));
  const emitted = new Set();
  const out = [];
  const visit = r => {
    const k = String(r[keyAt]);
    if (emitted.has(k)) return;
    emitted.add(k); // before recursing: a cycle among rows ends here, __verify reports it
    for (const f of self) {
      const parent = r[idx(f.from)];
      if (parent !== null && parent !== undefined && byKey.has(String(parent)))
        visit(byKey.get(String(parent)));
    }
    out.push(r);
  };
  for (const r of rows) visit(r);
  return out;
}

/**
 * Caveats of restoring a store that was CLOSED in the backup (do_flags.closed = 1), printed by restore-store-do.mjs before it writes.
 * Empty for any other store. do_flags is replayed last (restoreStoreOverHttp), which has consequences the operator must know first.
 */
export function closedStoreWarnings(dump) {
  const t = dump.find(x => x.table === 'do_flags');
  if (!t) return [];
  const name = t.columns.indexOf('name');
  const value = t.columns.indexOf('value');
  const closed = t.rows.some(r => r[name] === 'closed' && Number(r[value]) === 1);
  if (!closed) return [];
  return [
    'this store was CLOSED in the backup: the restored store stays closed (do_flags.closed=1 is part of the data)',
    'do_flags is replayed LAST on purpose: once it lands, every further __import / __unseal / --wipe on this StoreDO answers 423 STORE_CLOSED',
    'so the restore cannot be re-run on the same StoreDO and the final __verify cannot be repeated: use a FRESH StoreDO id for a re-run',
    'a replay that dies before do_flags leaves the target OPEN although the backup was closed: re-run on a fresh id, never serve it as is',
  ];
}

/**
 * Replay a store dump through the production __import path (parents first), then __verify it. `post(path, body, contentType)` and
 * the optional `get(path)` return parsed JSON. Tables the target does not have are reported ALL AT ONCE by name, before any write.
 */
export async function restoreStoreOverHttp(post, storeId, dumpIn, batch, get) {
  const base = `/cutover/stores/${storeId}`;
  // An older backup may still hold a table that moved to D1 (DO_MOVED_TABLES): it is skipped with a note, never a failure.
  const skippedMoved = dumpIn
    .filter(t => DO_MOVED_TABLES.has(t.table))
    .map(t => ({ table: t.table, rows: t.rows.length }));
  const dump = dumpIn.filter(t => !DO_MOVED_TABLES.has(t.table));
  let fks = null;
  if (get) {
    const have = new Set((await get(`${base}/__tables`)).tables);
    const missing = dump.filter(t => !have.has(t.table)).map(t => t.table);
    if (missing.length)
      throw new Error(
        `the target has no table ${missing.join(', ')} (in the backup, not in the current StoreDO schema)`
      );
    fks = (await get(`${base}/__fks`)).tables;
  }
  const byName = new Map(dump.map(t => [t.table, t]));
  // WARNING (closed stores): do_flags goes LAST on purpose, so a replay that dies BEFORE do_flags leaves a store that was closed in the backup
  // OPEN on the target; and once do_flags lands (closed=1) every further __import / __unseal / --wipe on that DO gets 423, so the final
  // __verify cannot be repeated or the restore re-run on the same DO. Use a fresh StoreDO id for a re-run (docs/DB-BACKUP-RESTORE.md).
  // do_flags goes LAST: a closed store's backup holds do_flags.closed = 1, and once that row lands the StoreDO refuses every further
  // __import (423 STORE_CLOSED), so a closed store could never be restored (found by the 2026-11-30 drill, store b803e0b6).
  const order = replayOrder([...byName.keys()], fks);
  const names = [...order.filter(n => n !== 'do_flags'), ...order.filter(n => n === 'do_flags')];
  for (const name of names) {
    const t = byName.get(name);
    const self = fks?.[name]?.self ?? [];
    const rows = orderSelfRefRows(t.columns, t.pk, t.rows, self);
    // a self-referencing table goes in as few pages as possible: defer_foreign_keys only spans one page
    const size = self.length ? 2000 : IMPORT_PAGE_ROWS;
    for (let page = 0, i = 0; i < rows.length; page++, i += size) {
      const head = JSON.stringify({ batch, table: t.table, page, columns: t.columns, pk: t.pk });
      const body = [head, ...rows.slice(i, i + size).map(r => JSON.stringify(r))].join('\n') + '\n';
      try {
        await post(`${base}/__import`, body, 'application/x-ndjson');
      } catch (e) {
        throw new Error(`table ${t.table} page ${page}: ${e.message}`, { cause: e });
      }
    }
  }
  const res = await post(
    `${base}/__verify`,
    JSON.stringify({
      fk: true,
      tables: dump.map(t => ({ table: t.table, columns: t.columns, pk: t.pk })),
    }),
    'application/json'
  );
  return { tables: res.tables, fk: res.fk, skippedMoved };
}

const pick = (j, ...paths) => {
  for (const p of paths) {
    const v = p.split('.').reduce((a, k) => (a == null ? a : a[k]), j);
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
};

/**
 * Real public + admin calls against the booted API for one restored store. `http(method, path, {headers, body})` -> {status, json}.
 * Returns [{name, ok, detail}]. A store with no products in the backup skips the product-dependent checks (named, not hidden).
 */
export async function apiChecksForStore(http, { store, productCount }) {
  const out = [];
  const add = (name, ok, detail = '') => out.push({ name, ok: !!ok, detail });
  // An inactive store is not served publicly (resolve 404, categories/products 400): that is correct behaviour, not a restore defect.
  if (store.status && store.status !== 'active') {
    add(
      'public API checks',
      true,
      `SKIPPED: inactive store (status ${store.status}; public 404/400 is expected)`
    );
    return out;
  }
  const host = store.domain || `${store.slug}.ebda.app`;
  const pub = { 'x-store-domain': host, 'x-store-id': store.id, 'cf-connecting-ip': '10.0.0.7' };

  const r = await http('GET', '/api/v1/public/store/resolve', { headers: pub });
  add(
    'store resolve by domain',
    r.status === 200 && pick(r.json, 'data.store.id', 'data.id') === store.id,
    `HTTP ${r.status}`
  );

  const c = await http('GET', '/api/v1/public/categories', { headers: pub });
  add('categories list', c.status === 200 && c.json?.success !== false, `HTTP ${c.status}`);

  const l = await http('GET', '/api/v1/public/products?limit=20', { headers: pub });
  const list = pick(l.json, 'data.products', 'data.items', 'data') ?? [];
  add(
    'products list',
    l.status === 200 && (productCount === 0 || (Array.isArray(list) && list.length > 0)),
    `HTTP ${l.status}, ${Array.isArray(list) ? list.length : '?'} rows`
  );

  if (productCount > 0 && Array.isArray(list) && list.length) {
    const first = list[0];
    const d = await http('GET', `/api/v1/public/products/${first.slug ?? first.id}`, {
      headers: pub,
    });
    const product = pick(d.json, 'data.product', 'data');
    add('product detail', d.status === 200 && product?.id === first.id, `HTTP ${d.status}`);
    const variant = (product?.variants ?? [])[0];
    const sid = `drill-${Date.now()}`;
    const body = {
      productId: first.id,
      quantity: 1,
      ...(variant ? { variantId: variant.id } : {}),
    };
    const add1 = await http('POST', `/api/v1/stores/${store.id}/cart/items`, {
      headers: { ...pub, 'x-session-id': sid },
      body,
    });
    const back = await http('GET', `/api/v1/stores/${store.id}/cart`, {
      headers: { ...pub, 'x-session-id': sid },
    });
    const items = pick(back.json, 'data.cart.items') ?? [];
    add(
      variant
        ? 'add variant to guest cart, read cart back'
        : 'add product to guest cart, read cart back',
      add1.status === 201 && Array.isArray(items) && items.length === 1,
      `add HTTP ${add1.status}, cart HTTP ${back.status}, ${items.length} item(s)`
    );
  } else {
    add(
      'product detail + cart',
      productCount === 0,
      productCount === 0
        ? 'SKIPPED: the backup holds no products for this store'
        : 'no product in the list'
    );
  }

  // Admin read. Merchant/staff tokens are ES256 from the identity service and the API checks them through the ACCOUNTS Service Binding
  // (JWKS + isRevoked on every request); a local worker has no such binding, so a test-minted token cannot be accepted (measured:
  // TOKEN_INVALID 401). Named as a limit rather than faked: the orders table itself is proven by the per-table content digest above.
  add(
    'admin orders list (test-minted token)',
    true,
    'SKIPPED: admin tokens need the ACCOUNTS binding, absent locally; orders content proven by digest'
  );
  return out;
}

/**
 * The drill. targets = {
 *   decrypt(buf), loadD1(sqlText) -> { tables, stores: [{id,slug,domain,owner_id}] },
 *   loadIdentity(sqlText) -> { tables }       // D1 ebda-identity restored into a SCRATCH D1 (never the live one)
 *   post(path, body, ctype) -> json,           // StoreDO admin surface of the LOCAL worker
 *   apiChecks?(store, productCount) -> checks[] // omitted for the CI fixture drill
 * }
 */
export async function runDrill({ io, targets, tier = 'daily', day, now = () => Date.now() }) {
  const checks = [];
  const t0 = now();
  const step = async (name, fn) => {
    const s = now();
    try {
      const r = await fn();
      checks.push({ name, ok: true, detail: '', ms: now() - s });
      return r;
    } catch (e) {
      checks.push({ name, ok: false, detail: String(e.message ?? e), ms: now() - s });
      return null;
    }
  };

  const set = await step('fetch + decrypt + decompress + sha256 against the manifest', () =>
    fetchBackupSet({ io, tier, day, decrypt: targets.decrypt })
  );
  if (!set) return finish(checks, t0, now, null);
  const { manifest, files } = set;

  const d1 = await step('restore D1 ebda-platform locally', async () =>
    targets.loadD1(files['d1-ebda-platform'].toString('utf8'))
  );
  if (d1) {
    const cmp = compareTables(manifest.artifacts['d1-ebda-platform'].tables, d1.tables);
    const bad = cmp.filter(c => !c.ok);
    checks.push({
      name: `D1: ${cmp.length - bad.length}/${cmp.length} tables equal (count + content digest)`,
      ok: bad.length === 0,
      detail: bad
        .slice(0, 5)
        .map(b => `${b.table} want ${b.want} got ${b.got}`)
        .join('; '),
      ms: 0,
    });
  }

  // ebda-identity (Ruling ICEBERG-BK-1): a v2+ manifest must carry it; a v1 manifest predates it and is reported, not failed.
  const idEntry = manifest.artifacts[IDENTITY_ARTIFACT];
  if (!idEntry)
    checks.push({
      name: 'D1 ebda-identity present in the backup set',
      ok: (manifest.version ?? 1) < 2,
      detail:
        (manifest.version ?? 1) < 2
          ? 'older (v1) backup taken before identity was backed up'
          : 'MISSING from a v2 manifest',
      ms: 0,
    });
  else {
    const idn = await step('restore D1 ebda-identity into a scratch D1', async () =>
      targets.loadIdentity(files[IDENTITY_ARTIFACT].toString('utf8'))
    );
    if (idn) {
      const cmp = compareTables(idEntry.tables, idn.tables);
      const bad = cmp.filter(c => !c.ok);
      const rows = cmp.reduce((a, c) => a + (c.got ?? 0), 0);
      checks.push({
        name: `D1 identity: ${cmp.length - bad.length}/${cmp.length} tables equal (count + content digest), ${rows} rows`,
        ok: bad.length === 0,
        detail: bad
          .slice(0, 5)
          .map(b => `${b.table} want ${b.want} got ${b.got}`)
          .join('; '),
        ms: 0,
      });
    }
  }

  const byId = new Map((d1?.stores ?? []).map(s => [s.id, s]));
  const batch = `restore-drill-${manifest.day}`;
  for (const [name, entry] of Object.entries(manifest.artifacts)) {
    if (!name.startsWith('do-')) continue;
    const id = name.slice(3);
    const dump = parseStoreDump(files[name].toString('utf8'));
    const res = await step(`store ${id}: replay ${dump.length} tables through __import`, () =>
      restoreStoreOverHttp(targets.post, id, dump, batch, targets.get)
    );
    if (!res) continue;
    const moved = new Set(res.skippedMoved.map(m => m.table));
    const cmp = await compareRestoredStore(entry.tables, res.tables, dump, moved);
    const bad = cmp.filter(c => !c.ok);
    const exempted = cmp.filter(c => c.exempt);
    if (exempted.length || moved.size)
      checks.push({
        name: `store ${id}: notes`,
        ok: true,
        detail: [
          ...exempted.map(
            c => `${c.table} not compared (${c.exempt}; backup ${c.want}, restored ${c.got})`
          ),
          ...res.skippedMoved.map(
            m => `${m.table} skipped: moved to D1 (${m.rows} stale row(s) in this older backup)`
          ),
        ].join('; '),
        ms: 0,
      });
    checks.push({
      name: `store ${id}: ${cmp.length - bad.length}/${cmp.length} tables equal (count + content digest)`,
      ok: bad.length === 0,
      detail: bad
        .slice(0, 5)
        .map(b => `${b.table} want ${b.want} got ${b.got}`)
        .join('; '),
      ms: 0,
    });
    checks.push({
      name: `store ${id}: foreign-key violations`,
      ok: (res.fk?.violations ?? 0) === 0,
      detail: JSON.stringify(res.fk?.sample ?? []),
      ms: 0,
    });
    if (targets.apiChecks) {
      const store = byId.get(id);
      if (!store)
        checks.push({
          name: `store ${id}: public + admin API checks`,
          ok: false,
          detail: 'store row missing from the restored D1',
          ms: 0,
        });
      else {
        const products = entry.tables.products?.count ?? 0;
        for (const c of await targets.apiChecks(store, products))
          checks.push({ ...c, name: `store ${id}: ${c.name}`, ms: 0 });
      }
    }
  }
  return finish(checks, t0, now, manifest);
}

function finish(checks, t0, now, manifest) {
  return { pass: checks.every(c => c.ok), checks, totalMs: now() - t0, day: manifest?.day ?? null };
}

export function formatReport(rep) {
  const lines = rep.checks.map(
    c =>
      `${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? ` (${c.detail})` : ''}${c.ms ? ` [${c.ms} ms]` : ''}`
  );
  lines.push(
    '',
    `${rep.pass ? 'DRILL PASS' : 'DRILL FAIL'}  backup day ${rep.day ?? '?'}  total ${(rep.totalMs / 1000).toFixed(1)} s`
  );
  return lines.join('\n');
}
