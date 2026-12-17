/**
 * Audit rows of one resource WITH the display name of the user who acted (NEON-ZERO-1, Ruling NZ-A-3).
 *
 * `AuditLog.user` is a join to `User`, which lives in the identity service: a store on its Durable Object cannot join it. On
 * Postgres the join is unchanged (one query, same select). On a DO store the rows are read from the DO and the names come from
 * ONE identity call (`getAccountsBrief`); an actor the identity service no longer knows (erased) reads as no user, exactly
 * like the `userId` of an erased user did on the join.
 */
import type { AuditLog } from '@ebda/database';
import { storeDb, storeMoney } from './repo-factory';
import { getAccountsBrief } from './identity-client';
import { d1All } from '../services/platform/billing-d1';

export type AuditActor = { firstName: string; lastName: string; role: string };
export type AuditRowWithActor = AuditLog & { user: AuditActor | null };

export async function listAuditWithActors(
  storeId: string,
  where: { resourceType: string; resourceId: string },
  take: number
): Promise<AuditRowWithActor[]> {
  const db = await storeDb(storeId);
  const base = { where: { storeId, ...where }, orderBy: { createdAt: 'desc' as const }, take };
  if (!(await storeMoney(storeId))) {
    return (await db.auditLog.findMany({
      ...base,
      include: { user: { select: { firstName: true, lastName: true, role: true } } },
    })) as unknown as AuditRowWithActor[];
  }
  const own = (await db.auditLog.findMany(base)) as AuditLog[];
  const rows = await withStoreLessRows(own, where, take);
  const ids = [...new Set(rows.map(r => r.userId).filter((x): x is string => !!x))];
  // The names are display-only: an identity call that fails shows the rows without actors, never an empty timeline.
  const briefs = new Map(
    (ids.length ? await getAccountsBrief(ids).catch(() => []) : []).map(b => [b.id, b])
  );
  return rows.map(r => {
    const b = r.userId ? briefs.get(r.userId) : undefined;
    return {
      ...r,
      user: b ? { firstName: b.firstName, lastName: b.lastName, role: b.role } : null,
    };
  });
}

/**
 * Rows written before the writer named the store (a route that passed no `storeId`) were filed store-less in the platform log, not in
 * the store's own audit table: the timeline read only the latter and showed nothing. The resource id is a UUID of a resource the
 * caller was already shown to own (the route checked it against the store), so a store-less row of that resource is this store's.
 * A platform log that cannot be read leaves the store's own rows as they are.
 */
async function withStoreLessRows(
  own: AuditLog[],
  where: { resourceType: string; resourceId: string },
  take: number
): Promise<AuditLog[]> {
  let legacy: AuditLog[] = [];
  try {
    const found = await d1All<{
      id: string;
      actor_id: string | null;
      action: string;
      meta: string | null;
      created_at: number;
    }>(
      `SELECT id, actor_id, action, meta, created_at FROM platform_audit_log
       WHERE target_type = ?1 AND target_id = ?2 AND store_id IS NULL ORDER BY created_at DESC LIMIT ?3`,
      where.resourceType,
      where.resourceId,
      take
    );
    legacy = found.map(r => {
      let meta: { details?: unknown; ipAddress?: string | null; userAgent?: string | null } = {};
      try {
        meta = JSON.parse(r.meta ?? '{}') ?? {};
      } catch {
        // free JSON that does not parse: the row still shows, without details
      }
      return {
        id: r.id,
        action: r.action,
        userId: r.actor_id,
        storeId: null,
        resourceType: where.resourceType,
        resourceId: where.resourceId,
        details: meta.details ?? {},
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        createdAt: new Date(r.created_at),
      } as AuditLog;
    });
  } catch {
    return own;
  }
  const seen = new Set(own.map(r => r.id));
  return [...own, ...legacy.filter(r => !seen.has(r.id))]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, take);
}
