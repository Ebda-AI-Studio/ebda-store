/**
 * Storefront CUSTOMER auth on the StoreDO (NEON-ZERO-1 N-9, Ruling NZ-A3): routing, markers, the DO client and the scoped
 * one-time tokens. Merchant / staff / admin auth is identity-service based and never comes through here.
 *
 * A DO store's customers are served by its StoreDO exactly when D1 `system_settings` holds `customer_auth_cutover.<storeId>`
 * (per store) or `customer_auth_cutover.__all` (global). A store created on its DO gets the marker in the same D1 batch as its
 * `stores` row (lib/store-create-do.ts); for a store that was MOVED only `scripts/cf/cutover-customer-auth.mjs --commit` writes it,
 * after copying and verifying the store's rows. Before the marker every call is served by Postgres where Postgres exists (Ruling
 * NEON-ZERO-2: one marker, one source of truth, no dual read).
 *
 * On a Worker without Postgres (Ruling NZ-D23) a store with no marker is asked where it comes from (`unmarkedOnWorker`): created in
 * its DO -> served there and the marker is written; moved in -> 503 + P1, never an empty customer list.
 *
 * ONE freeze mechanism: platform/cutover.ts `readCutoverKeys` (#407's), keyed per store here. The freeze row
 * carries an expiry, "off" is never cached while frozen, a write is refused 503 by an isolate that has not yet seen the marker while the freeze exists (one that has seen it writes to the DO; Ruling NZ-PG-5), and the script
 * follows freeze -> drain -> snapshot -> copy -> verify -> flip -> settle -> drift check on a NEW connection -> lift.
 * Marker unreadable -> 503 (fail closed).
 */
import crypto from 'crypto';
import { cfBindings } from '../cf/bindings';
import { AppError } from '../middleware/error-handler';
import { sendAlert } from '../services/alerts.service';
import logger from './logger';
import { postgresRemovedOnThisWorker } from './postgres-present';
import { backendFor, storeDo } from './store-backend';
import {
  readCutoverKeys,
  readCutoverKeysMany,
  resetCutoverCache,
  type CutoverKeys,
  type MarkerD1,
} from '../services/platform/cutover';

export const OFF_TTL_MS = 10_000;
export const markerKey = (storeId: string) => `customer_auth_cutover.${storeId}`;
export const GLOBAL_MARKER_KEY = 'customer_auth_cutover.__all';
export const freezeKey = (storeId: string) => `customer_auth_freeze.${storeId}`;
/** Written by the script while ANY store is frozen: unscoped Postgres-era tokens (reset links) cannot name their store. */
export const ANY_FREEZE_KEY = 'customer_auth_freeze.__any';

const d1 = () => (cfBindings() as { PLATFORM_DB?: MarkerD1 } | undefined)?.PLATFORM_DB;

// Freeze + marker semantics are platform/cutover.ts's `readCutoverKeys` (ONE mechanism, Ruling NZ-INTEG-1); only the keys
// are per store here. "off" is never cached while a freeze exists; a WRITE never trusts a cached "off" and is refused
// (retryable 503) while a freeze exists, unless this isolate already cached the marker as "on" (then it writes the DO; NZ-PG-5).
const on = new Set<string>();
const offUntil = new Map<string, number>();
/** Test seam. */
export function resetCustomerAuthCaches(): void {
  on.clear();
  offUntil.clear();
  notMovedAlerted.clear();
  resetCutoverCache();
}

/** The store was moved onto its DO but its customer accounts were not: nobody may be told "no such customer" from an empty list. */
export const CUSTOMER_ACCOUNTS_NOT_MOVED = 'CUSTOMER_ACCOUNTS_NOT_MOVED';
const notMovedAlerted = new Set<string>();

const unreadable = () =>
  new AppError(503, 'CUSTOMER_AUTH_CUTOVER_UNREADABLE', 'Platform database is unavailable');
const frozenError = () =>
  new AppError(503, 'CUSTOMER_AUTH_FROZEN', 'This data is being moved; retry in a minute', {
    retryable: true,
    retryAfterSeconds: 30,
  });

const keysFor = (storeId: string | null): CutoverKeys => ({
  markers: storeId ? [markerKey(storeId), GLOBAL_MARKER_KEY] : [],
  freezes: storeId ? [freezeKey(storeId), ANY_FREEZE_KEY] : [ANY_FREEZE_KEY],
  unreadable,
  unfreezeHint: () =>
    'node scripts/cf/cutover-customer-auth.mjs --unfreeze --store <id> (same --d1 flags)',
  alertTitle: 'Customer auth cutover: an expired freeze was left behind',
});

/** Marker (store or global) and freeze (store or any) in ONE read. */
const readKeys = (db: MarkerD1, storeId: string | null) => readCutoverKeys(db, keysFor(storeId));

/**
 * Per-store sweeps (cron loops over stores): resolve the markers of ALL `storeIds` in one batched D1 read and fill the caches
 * `customerAuthOnDo` reads, so the loop's per-store calls cost 0 reads instead of 1 each (Sentry EBDA-API-Z). Same rules as
 * the per-store read: "on" cached for good, "off" for OFF_TTL_MS and never while frozen. Stores already cached are skipped.
 * Call it per chunk right before that chunk is processed (the "off" TTL is short). No D1 binding -> no-op.
 */
export async function primeCustomerAuthRoutes(storeIds: readonly string[]): Promise<void> {
  const db = d1();
  if (!db) return;
  const todo = [...new Set(storeIds)].filter(
    id => !on.has(id) && (offUntil.get(id) ?? 0) <= Date.now()
  );
  if (todo.length === 0) return;
  const verdicts = await readCutoverKeysMany(
    db,
    todo.map(id => keysFor(id))
  );
  todo.forEach((id, i) => {
    const { moved, frozen } = verdicts[i]!;
    if (moved) on.add(id);
    else if (!frozen) offUntil.set(id, Date.now() + OFF_TTL_MS);
  });
}

/** READ path: true when this store's customers are served by its StoreDO. "On" is cached for good; "off" for OFF_TTL_MS, never while frozen. */
// pq-allow(unused-export): used here; imported by the unit tests
export async function customerAuthOnDo(storeId: string): Promise<boolean> {
  if (on.has(storeId)) return true;
  const db = d1();
  if (!db) return false;
  if ((offUntil.get(storeId) ?? 0) > Date.now()) return false;
  const { moved, frozen } = await readKeys(db, storeId);
  if (moved) {
    on.add(storeId);
    return true;
  }
  if (!frozen) offUntil.set(storeId, Date.now() + OFF_TTL_MS);
  return false;
}

/** WRITE path: never from a stale "off"; refused (503) while a freeze exists and this isolate has not cached the marker (Ruling NZ-PG-5). */
async function customerAuthOnDoForWrite(storeId: string): Promise<boolean> {
  if (on.has(storeId)) return true;
  const db = d1();
  if (!db) return false;
  const { moved, frozen } = await readKeys(db, storeId);
  if (frozen) throw frozenError();
  if (moved) {
    on.add(storeId);
    return true;
  }
  return false;
}

/** For a Postgres-era token that names no store (reset link): refused while ANY store is being copied. */
export async function assertNoCustomerAuthFreeze(): Promise<void> {
  const db = d1();
  if (!db) return;
  if ((await readKeys(db, null)).frozen) throw frozenError();
}

/**
 * The marker of a store created ON a Durable Object (it has no Postgres customers to copy), as a prepared D1 statement:
 * lib/store-create-do.ts puts it in the SAME atomic batch as the `stores` row. Idempotent, and a no-op when the `stores` row was not
 * written (the plan limit refused the insert).
 */
export function customerAuthMarkerStatement<S>(
  db: { prepare(sql: string): { bind(...v: unknown[]): S } },
  storeId: string
): S {
  return db
    .prepare(
      "INSERT INTO system_settings (id, key, value, category, is_public) SELECT ?, ?, ?, 'cutover', 0 WHERE EXISTS (SELECT 1 FROM stores WHERE id = ?) ON CONFLICT (key) DO NOTHING"
    )
    .bind(
      crypto.randomUUID(),
      markerKey(storeId),
      JSON.stringify({ on: true, by: 'store-create' }),
      storeId
    );
}

/** Writes that marker on its own: a store created before creation wrote it (`unmarkedOnWorker`). */
// pq-allow(unused-export): used here; imported by the unit tests
export async function markCustomerAuthOnDo(
  db: {
    prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } };
  },
  storeId: string
): Promise<void> {
  await customerAuthMarkerStatement(db, storeId).run();
}

/**
 * A DO store with no marker on a Worker without Postgres. Its own DO knows whether it was created there (op `origin`):
 *   - created there: its customers were never anywhere else, so the DO serves them, and the marker is written so that the state on
 *     record matches what runs (a failed write is logged and tried again by the next isolate);
 *   - moved in: its accounts may still be outside, so every call is refused 503 and a P1 names the store (once per isolate, and
 *     sendAlert throttles the same title across isolates);
 *   - no answer from the DO: 503, like an unreadable marker.
 * Reached only after the marker read, so "unreadable = 503" and the freeze of a write come first.
 */
async function unmarkedOnWorker(storeId: string): Promise<CustomerAuthRoute> {
  const client = new CustomerAuthClient(storeId);
  let createdHere: boolean;
  try {
    ({ createdHere } = await client.call<{ createdHere: boolean }>('origin'));
  } catch (err) {
    logger.error({ err, storeId }, '[customer-auth] store origin unreadable');
    throw unreadable();
  }
  if (createdHere) {
    on.add(storeId);
    const db = cfBindings() as { PLATFORM_DB?: Parameters<typeof markCustomerAuthOnDo>[0] };
    if (db.PLATFORM_DB)
      await markCustomerAuthOnDo(db.PLATFORM_DB, storeId).catch(err =>
        logger.warn({ err, storeId }, '[customer-auth] marker of a created store was not written')
      );
    return { kind: 'do', client };
  }
  if (!notMovedAlerted.has(storeId)) {
    notMovedAlerted.add(storeId);
    void sendAlert({
      level: 'p1',
      source: 'api.customer_accounts_not_moved',
      // the id is in the title because alerts are throttled per title: a second store must not be swallowed by the first
      title: `Store ${storeId} cannot sign its shoppers in: their accounts were never moved`,
      body:
        `Store ${storeId} was moved onto its Durable Object, but system_settings has no ${markerKey(storeId)} row and this Worker ` +
        'has no Postgres. Sign-up and sign-in answer 503 there. See docs/runbooks/customer-auth-cutover.md.',
      context: { storeId, marker: markerKey(storeId) },
    })
      .catch(() => 'failed')
      .then(outcome => {
        if (outcome === 'failed') notMovedAlerted.delete(storeId); // not delivered: the next refusal tries again
      });
  }
  throw new AppError(
    503,
    CUSTOMER_ACCOUNTS_NOT_MOVED,
    'Customer accounts of this store are not available right now',
    { messageAr: 'حسابات العملاء في المتجر ده مش متاحة دلوقتي.' }
  );
}

export type CustomerAuthRoute = { kind: 'do'; client: CustomerAuthClient } | { kind: 'pg' };

/**
 * Where a storefront customer's auth lives. `storeId` null/undefined = the admin namespace -> pg (never the DO).
 * `write`: a Postgres-bound WRITE for a DO store is refused (503) while its rows are frozen for the copy.
 */
export async function customerAuthRoute(
  storeId: string | null | undefined,
  opts: { write: boolean }
): Promise<CustomerAuthRoute> {
  if (!storeId || typeof storeId !== 'string') return { kind: 'pg' };
  if ((await backendFor(storeId)) !== 'do') return { kind: 'pg' };
  const onDo = opts.write
    ? await customerAuthOnDoForWrite(storeId)
    : await customerAuthOnDo(storeId);
  if (onDo) return { kind: 'do', client: new CustomerAuthClient(storeId) };
  return postgresRemovedOnThisWorker() ? unmarkedOnWorker(storeId) : { kind: 'pg' };
}

interface AuthStub {
  authOp(
    storeId: string,
    op: string,
    argsJson: string
  ): Promise<
    { ok: true; json: string } | { ok: false; code: string; status: number; message: string }
  >;
}

/** The DO's customer-auth operations (packages/repo/src/do/customer-auth.ts). A refusal is an AppError with the DO's status. */
export class CustomerAuthClient {
  constructor(readonly storeId: string) {}

  async call<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    const { encodeRpc, decodeRpc } = await import('@ebda-src/repo');
    const stub = storeDo(this.storeId) as unknown as AuthStub;
    const r = await stub.authOp(this.storeId, op, encodeRpc(args));
    if (!r.ok) throw new AppError(r.status, r.code, r.message);
    return decodeRpc<T>(r.json);
  }
}

// ---- one-time tokens (email verification, password reset) -------------------------------------------------------------------
// A token for a DO store carries its store id, so redeeming it addresses the right DO without a directory read:
// `<storeId>~<64 hex>`. Only the sha256 of the whole string is stored. The store id is not a secret; a token still needs its
// 256 random bits to match a row in THAT store's DO, so naming another store's id only reaches a DO that does not hold it.
const SCOPED = /^([A-Za-z0-9][A-Za-z0-9._:-]{0,127})~([a-f0-9]{64})$/;

export function mintScopedToken(storeId: string): { token: string; hash: string } {
  const token = `${storeId}~${crypto.randomBytes(32).toString('hex')}`;
  return { token, hash: sha256(token) };
}
export const sha256 = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');

export function scopedTokenStore(token: unknown): string | null {
  if (typeof token !== 'string' || token.length > 256) return null;
  const m = SCOPED.exec(token);
  return m ? m[1] : null;
}

/** The DO client for a presented scoped token, or null when the token is not scoped / the store is not on its DO. */
export async function clientForScopedToken(token: unknown): Promise<CustomerAuthClient | null> {
  const storeId = scopedTokenStore(token);
  if (!storeId) return null;
  const r = await customerAuthRoute(storeId, { write: false });
  return r.kind === 'do' ? r.client : null;
}
