/**
 * NEON-ZERO-1 (N-6 / N-7): store access and membership on D1, behind the `access` cutover marker
 * (services/platform/cutover.ts; family models `storeStaff`, `staffInvite`).
 *
 * ONE source per fact once the marker exists (Ruling NEON-ZERO-2, no dual-read):
 *   - membership (`store_staff`) and invitations (`staff_invites`): D1. Reads AND writes, through the routed `prisma` proxy
 *     (router.ts) or the statements below.
 *   - the facts the gate decides on (owner, status, billing suspension, name, deleted): D1 `stores`, the directory row that
 *     store-directory-sync.ts mirrors from every Store write in the same handler (Postgres stays authoritative for the Store
 *     row until N-18; the hourly reconcile repairs drift). Owner transfer / suspension / delete reach D1 in the request that
 *     made them, before the response.
 *
 * Staleness class of the gate: NEVER-stale. There is no cache of membership or owner anywhere: every admin request reads D1
 * (one statement, `gateRead`), so removing a staff member or transferring ownership takes effect on the very next request,
 * independent of the (<= 5 min) token claims. The only memo is per request (store-access.ts). `invalidate*`: none needed.
 *
 * D1 has no `SELECT ... FOR UPDATE`. What replaces the Postgres seat lock (`assertWithinLimit` under a store row lock):
 * one `INSERT ... SELECT ... WHERE (SELECT count(*)) < cap` statement per membership, and for an invitation accept one
 * `batch` (atomic) of that insert plus the invite consume, so two simultaneous accepts cannot both take the last seat and a
 * failed seat check never burns the invitation.
 */
import { prisma, withStore, type StoreStatus } from '@ebda/database';
import { resolveStoreTimeZone } from '@ebda/shared';
import { cfBindings } from '../../cf/bindings';
import { AppError } from '../../middleware/error-handler';
import logger from '../../lib/logger';
import { platformFamilyOnD1 } from './cutover';
import { erasePlatformSubject, type D1Like } from '../../cf/erasure/platform-subject';

interface Stmt {
  bind(...v: unknown[]): Stmt & {
    all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
    first<T = Record<string, unknown>>(): Promise<T | null>;
    run(): Promise<{ meta?: { changes?: number } }>;
  };
}
interface RawD1 {
  prepare(sql: string): Stmt;
  batch(stmts: unknown[]): Promise<Array<{ meta?: { changes?: number } }>>;
}

function raw(): RawD1 {
  const d1 = (cfBindings() as { PLATFORM_DB?: RawD1 } | undefined)?.PLATFORM_DB;
  if (!d1) throw new AppError(503, 'PLATFORM_DB_UNBOUND', 'Platform database is not bound');
  return d1;
}

type TenantTx = Parameters<Parameters<typeof withStore>[1]>[0];

/** Is store membership served by D1 now? Binding absent (Node, unit tests, local dev) -> false. */
export const onAccessD1 = (): Promise<boolean> => platformFamilyOnD1('access');

/**
 * `withStore` for a callback that touches only access-family models. After the cutover it runs the callback on the routed
 * `prisma` proxy WITHOUT opening a Postgres tenant transaction (so it works with Postgres down); before it, exactly
 * `withStore`. Never put a non-family model call inside `fn`: after the cutover it would run outside any tenant scope.
 */
export async function inAccessScope<T>(
  storeId: string,
  fn: (tx: TenantTx) => Promise<T>
): Promise<T> {
  if (await onAccessD1()) return fn(prisma as unknown as TenantTx);
  return withStore(storeId, fn);
}

export interface GateStore {
  id: string;
  ownerId: string;
  name: string;
  status: StoreStatus;
  billingSuspendedReason: string | null;
  platformSuspendedReason: string | null;
  createdAt: Date | null;
  /** Set once a deletion retired the directory row (the data is retained, the store no longer resolves). */
  deletedAt: Date | null;
}

/**
 * The whole access decision input in ONE D1 statement: the store row and, when `userId` is given, whether that user holds a
 * `store_staff` row for it. `null` = no such store (404). A soft-deleted store IS returned here with `deletedAt` set (callers
 * decide: `requireStoreAccess` / `checkStoreAccess` answer 404 for it; `retireStoreDirectoryRow` marks deleted stores inactive).
 */
export async function gateRead(
  storeId: string,
  userId: string | null
): Promise<{ store: GateStore; isStaff: boolean } | null> {
  let row: {
    id: string;
    owner_id: string;
    name: string;
    status: string;
    billing_suspended_reason: string | null;
    platform_suspended_reason: string | null;
    created_at: number | null;
    deleted_at: number | null;
    staff_id: string | null;
  } | null;
  try {
    row = await raw()
      .prepare(
        `SELECT s.id, s.owner_id, s.name, s.status, s.billing_suspended_reason, s.platform_suspended_reason, s.created_at, s.deleted_at, m.id AS staff_id
           FROM stores s
           LEFT JOIN store_staff m ON m.store_id = s.id AND m.user_id = ?2
          WHERE s.id = ?1`
      )
      .bind(storeId, userId ?? '')
      .first();
  } catch (e) {
    if (e instanceof AppError) throw e;
    // Fail closed: an unreadable membership store is an outage, never "allowed" and never a 404.
    throw new AppError(503, 'ACCESS_UNAVAILABLE', 'Access check is unavailable, try again');
  }
  if (!row) return null;
  return {
    store: {
      id: row.id,
      ownerId: row.owner_id,
      name: row.name,
      status: row.status as StoreStatus,
      billingSuspendedReason: row.billing_suspended_reason,
      platformSuspendedReason: row.platform_suspended_reason,
      createdAt: row.created_at === null ? null : new Date(Number(row.created_at)),
      deletedAt: row.deleted_at == null ? null : new Date(Number(row.deleted_at)),
    },
    isStaff: row.staff_id !== null,
  };
}

/** Ids (of `ids`) of stores that exist in the directory and are not soft-deleted. */
export async function liveStoreIdsD1(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const marks = chunk.map((_, j) => `?${j + 1}`).join(', ');
    const r = await raw()
      .prepare(`SELECT id FROM stores WHERE deleted_at IS NULL AND id IN (${marks})`)
      .bind(...chunk)
      .all<{ id: string }>();
    for (const x of r.results ?? []) out.add(x.id);
  }
  return out;
}

/** Directory facts of live stores for a staff member's store list (name, Arabic name, logo, slug, status, time zone), id order. */
export async function storeBriefsD1(ids: string[]): Promise<
  Array<{
    id: string;
    name: string;
    nameAr: string | null;
    logo: string | null;
    slug: string;
    status: string;
    timezone: string;
  }>
> {
  const out: Array<{
    id: string;
    name: string;
    nameAr: string | null;
    logo: string | null;
    slug: string;
    status: string;
    timezone: string;
  }> = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const marks = chunk.map((_, j) => `?${j + 1}`).join(', ');
    const r = await raw()
      .prepare(
        `SELECT id, name, name_ar, logo, slug, status, timezone FROM stores WHERE deleted_at IS NULL AND id IN (${marks}) ORDER BY id`
      )
      .bind(...chunk)
      .all<{
        id: string;
        name: string;
        name_ar: string | null;
        logo: string | null;
        slug: string;
        status: string;
        timezone: string | null;
      }>();
    for (const x of r.results ?? [])
      out.push({
        id: x.id,
        name: x.name,
        nameAr: x.name_ar,
        logo: x.logo,
        slug: x.slug,
        status: x.status,
        timezone: resolveStoreTimeZone(x.timezone),
      });
  }
  return out;
}

/** The live (not soft-deleted) stores `ownerId` owns, id order. D1 twin of `ebda_owned_store_ids`. */
export async function ownedStoreIdsD1(ownerId: string): Promise<string[]> {
  const r = await raw()
    .prepare('SELECT id FROM stores WHERE owner_id = ?1 AND deleted_at IS NULL ORDER BY id')
    .bind(ownerId)
    .all<{ id: string }>();
  return (r.results ?? []).map(x => x.id);
}

/** `stores.owner_id` of a live store (null when unknown / deleted). */
export async function storeOwnerIdD1(storeId: string): Promise<string | null> {
  const r = await raw()
    .prepare('SELECT owner_id FROM stores WHERE id = ?1 AND deleted_at IS NULL')
    .bind(storeId)
    .first<{ owner_id: string }>();
  return r?.owner_id ?? null;
}

/** Is `userId` the owner of a live store `storeId`? (merchant MCP key check). */
export async function isOwnerD1(storeId: string, userId: string): Promise<boolean> {
  const r = await gateRead(storeId, null);
  return r?.store.ownerId === userId;
}

const SEAT_INSERT = `INSERT INTO store_staff (id, store_id, user_id, created_at)
  SELECT ?1, ?2, ?3, ?4
   WHERE EXISTS (SELECT 1 FROM stores WHERE id = ?2)
     AND NOT EXISTS (SELECT 1 FROM store_staff WHERE store_id = ?2 AND user_id = ?3)
     AND (?5 IS NULL OR (SELECT count(*) FROM store_staff WHERE store_id = ?2) < ?5)`;

/**
 * Add a staff member under the seat cap (`cap` null = unlimited) in ONE statement. Returns the new membership id, or `null`
 * when nothing was inserted (already a member, no such store, or the cap is full: the caller tells them apart).
 */
export async function addStaffWithinCap(
  storeId: string,
  userId: string,
  cap: number | null
): Promise<string | null> {
  const id = crypto.randomUUID();
  const r = await raw().prepare(SEAT_INSERT).bind(id, storeId, userId, Date.now(), cap).run();
  return Number(r.meta?.changes ?? 0) === 1 ? id : null;
}

/**
 * Accept an invitation atomically (one D1 `batch`): add the membership under the cap if the invite is pending and unexpired,
 * then consume the invite ONLY IF the user is a member afterwards. A full cap therefore leaves the invite pending (the
 * Postgres version rolled the consume back with the transaction). `added` = a membership row was created, `consumed` = the
 * invite moved to accepted by this call.
 */
export async function acceptInviteWithinCap(input: {
  inviteId: string;
  storeId: string;
  email: string;
  userId: string;
  cap: number | null;
}): Promise<{ added: boolean; consumed: boolean }> {
  const now = Date.now();
  const d1 = raw();
  const insert = d1
    .prepare(
      `INSERT INTO store_staff (id, store_id, user_id, created_at)
     SELECT ?1, ?2, ?3, ?4
      WHERE EXISTS (SELECT 1 FROM staff_invites WHERE id = ?6 AND store_id = ?2 AND email = ?7 AND status = 'pending' AND expires_at > ?4)
        AND NOT EXISTS (SELECT 1 FROM store_staff WHERE store_id = ?2 AND user_id = ?3)
        AND (?5 IS NULL OR (SELECT count(*) FROM store_staff WHERE store_id = ?2) < ?5)`
    )
    .bind(
      crypto.randomUUID(),
      input.storeId,
      input.userId,
      now,
      input.cap,
      input.inviteId,
      input.email
    );
  const consume = d1
    .prepare(
      `UPDATE staff_invites SET status = 'accepted', accepted_by = ?1, decided_at = ?2
      WHERE id = ?3 AND store_id = ?4 AND email = ?5 AND status = 'pending' AND expires_at > ?2
        AND EXISTS (SELECT 1 FROM store_staff WHERE store_id = ?4 AND user_id = ?1)`
    )
    .bind(input.userId, now, input.inviteId, input.storeId, input.email);
  let res: Array<{ meta?: { changes?: number } }>;
  try {
    res = await d1.batch([insert, consume]);
  } catch {
    throw new AppError(503, 'ACCESS_UNAVAILABLE', 'Access change is unavailable, try again');
  }
  return {
    added: Number(res[0]?.meta?.changes ?? 0) === 1,
    consumed: Number(res[1]?.meta?.changes ?? 0) === 1,
  };
}

/**
 * User erasure on the platform D1 (idempotent, verified). The Postgres twin was the FK cascade `store_staff.user_id -> users`; D1 has
 * no FK to the identity-owned user, so every row the erasure classification ties to the user is handled here by the classification-driven
 * engine (cf/erasure/platform-subject.ts, Ruling FOLD-ERASURE-1): memberships, devices, legal acceptances and notice deliveries,
 * API keys (deleted); actor ids on surviving audit / approval / invitation rows (replaced); invitations by address (revoked, address
 * overwritten). One atomic batch, then a read-back; anything left throws (503) so the caller does not report the erasure as done.
 */
export async function eraseUserAccess(userId: string, email: string | null): Promise<void> {
  try {
    const { pseudonym } = await erasePlatformSubject(raw() as unknown as D1Like, { userId, email });
    // NZ-N27B: the kept consent evidence now names `pseudonym`. Record it beside a hash of the user id (never the id itself), so a later
    // claim can tie the evidence back to the person (hash the known id, match) without the erasure having kept the person.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(userId));
    const subjectHash = [...new Uint8Array(digest)]
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
    logger.info({ pseudonym, subjectHash }, '[erasure] consent evidence pseudonym recorded');
  } catch (e) {
    // The caller only sees a retry answer, so the cause is logged here. A database message may quote a value: the person's id and
    // address are cut out first.
    let cause = e instanceof Error ? e.message : String(e);
    for (const value of [userId, email]) {
      const pattern = value?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (pattern) cause = cause.replace(new RegExp(pattern, 'gi'), '[person]');
    }
    logger.error({ cause }, '[erasure] platform access cleanup failed');
    throw new AppError(
      503,
      'ERASURE_ACCESS_INCOMPLETE',
      'User access cleanup did not complete, retry'
    );
  }
}

/**
 * Remove a staff member in ONE atomic batch: the membership AND every pending invitation that could bring them back (by their
 * address, and any pending row already tied to them), so a crash between the two can never leave a removed member able to
 * rejoin through an old link. Returns whether a membership row was deleted.
 */
export async function removeStaffMember(
  storeId: string,
  userId: string,
  email: string | null
): Promise<boolean> {
  const d1 = raw();
  const now = Date.now();
  try {
    const res = await d1.batch([
      d1
        .prepare('DELETE FROM store_staff WHERE store_id = ?1 AND user_id = ?2')
        .bind(storeId, userId),
      d1
        .prepare(
          "UPDATE staff_invites SET status = 'expired', decided_at = ?2 WHERE store_id = ?1 AND status = 'pending' AND (accepted_by = ?3 OR lower(email) = lower(?4))"
        )
        .bind(storeId, now, userId, email ?? ''),
    ]);
    return Number(res[0]?.meta?.changes ?? 0) === 1;
  } catch {
    throw new AppError(503, 'ACCESS_UNAVAILABLE', 'Access change is unavailable, try again');
  }
}
