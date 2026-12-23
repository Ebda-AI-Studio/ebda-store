/**
 * The cutover admin surface on the API Worker (Rulings CUTOVER-2/3/4, docs/runbooks/cutover-cf.md):
 *
 *   /cutover/stores/<storeId>/{__import,__verify,__seal,__status,__unseal,__diff,__analytics,__auth,__export,__tables,__fks}
 *
 * The bearer check against CUTOVER_IMPORT_SECRET happens HERE, before the StoreDO sees the request, with
 * the constant-time compare that lives next to the handler (packages/cf-migrate, shared with the rehearsal
 * harness: one source, not a copy). Fail closed: no secret on the Worker = 503, never an open door.
 * Every path under /cutover/ is answered here and never reaches Express.
 *
 * The cutover is finished: its write actions are closed (410). The reads stay, and so do __import, __unseal and __seal, which
 * restoring a store needs (scripts/ops/restore-store-do.mjs, docs/DB-BACKUP-RESTORE.md).
 */
import { z } from 'zod/v3';
import { authorizeCutover } from '../../../../packages/cf-migrate/src/store-admin.mjs';
import logger from '../lib/logger';
import type { CfBindings } from './bindings';

export const CUTOVER_PREFIX = '/cutover/';

const ACTIONS = {
  __import: 'POST',
  __verify: 'POST',
  __seal: 'POST',
  __unseal: 'POST',
  __diff: 'POST',
  // Ruling NZ-AN-1: the per-store analytics copy; only its status is still read
  __analytics: 'POST',
  // N-9: the customer-auth verify channel. Body {op, args}; only the ops below.
  __auth: 'POST',
  // Ruling NZ-BACKUP-1: read-only page of a table for the nightly off-Cloudflare backup (scripts/ops/backup-cf.mjs).
  __export: 'POST',
  __status: 'GET',
  // verify-store.mjs asks every DO for its table list (the DO must hold no table the cutover did not look at); without this
  // entry the Worker answered 404 and verify refused every store on the deployed API (found live 2026-10-31).
  __tables: 'GET',
  // Ruling NZ-BACKUP-1: read-only foreign-key map, so a restore replays parent tables first.
  __fks: 'GET',
} as const;

/** The only customer-auth operations the cutover channel may run (never login / refresh / reset). */
const AUTH_CUTOVER_OPS = new Set(['exportRowsPage', 'counts', 'isLive']);
const CLOSED_AUTH_OPS = new Set(['importRows', 'markLive']);

/** Closed whole: answered before any key is read. */
const CLOSED_ACTIONS = new Set(['__auditimport', '__rebase']);

/** The only actions BACKUP_EXPORT_SECRET opens (Ruling NZ-BACKUP-1): reads, never a write. */
export const BACKUP_READ_ACTIONS = new Set(['__export', '__tables', '__status', '__fks']);

/** Store ids are UUIDs (lowercase); the DO instance name IS the id (lib/store-backend.ts storeDo()). */
const StoreId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

const json = (body: unknown, status: number, headers?: Record<string, string>): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const closed = (): Response =>
  json({ ok: false, code: 'CUTOVER_FINISHED', error: 'the cutover is finished' }, 410);

/** Answers a /cutover/ request, or null when the path is not ours. */
export async function routeCutover(request: Request, env: CfBindings): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(CUTOVER_PREFIX)) return null;

  const m = /^\/cutover\/stores\/([^/]+)\/(__[a-z]+)$/.exec(url.pathname);
  const action = m?.[2];
  if (CLOSED_ACTIONS.has(action ?? '')) return closed();

  const secret = typeof env.CUTOVER_IMPORT_SECRET === 'string' ? env.CUTOVER_IMPORT_SECRET : '';
  // Ruling NZ-BACKUP-1: a SECOND secret that opens only the read-only actions, so the nightly backup never needs the cutover
  // secret (which is deleted when the cutover window closes). It cannot reach __import / __seal / __unseal / ... .
  const backupSecret = typeof env.BACKUP_EXPORT_SECRET === 'string' ? env.BACKUP_EXPORT_SECRET : '';
  if (secret.length < 24 && backupSecret.length < 24) {
    // Unset (or too short to be a secret): the window is not open. Closed, and loud in the logs.
    logger.warn(
      { configured: secret.length > 0 || backupSecret.length > 0 },
      '[cutover] refused: CUTOVER_IMPORT_SECRET and BACKUP_EXPORT_SECRET are unset or shorter than 24 characters'
    );
    return json({ ok: false, error: 'cutover disabled' }, 503);
  }
  const fullAccess = authorizeCutover(request, secret);
  const readOnlyAccess =
    !fullAccess && BACKUP_READ_ACTIONS.has(action ?? '') && authorizeCutover(request, backupSecret);
  if (!fullAccess && !readOnlyAccess) {
    logger.warn({ path: url.pathname }, '[cutover] refused: bad or missing bearer');
    return json({ ok: false, error: 'unauthorized' }, 401, { 'www-authenticate': 'Bearer' });
  }

  if (!m || !action || !Object.hasOwn(ACTIONS, action))
    return json({ ok: false, error: 'not found' }, 404);
  const id = StoreId.safeParse(m[1]);
  if (!id.success) return json({ ok: false, error: 'invalid store id' }, 400);
  if (request.method !== ACTIONS[action as keyof typeof ACTIONS])
    return json({ ok: false, error: 'method not allowed' }, 405);

  if (action === '__analytics') {
    let op: unknown;
    try {
      op = ((await request.clone().json()) as { op?: unknown }).op;
    } catch {
      return json({ ok: false, error: 'bad json' }, 400);
    }
    if (op !== 'analyticsImportStatus') return closed();
  }

  const ns = env.STORE_DO;
  if (!ns) return json({ ok: false, error: 'STORE_DO is not bound' }, 503);
  if (action === '__auth') {
    const body = (await request.json().catch(() => null)) as {
      op?: unknown;
      args?: unknown;
    } | null;
    if (body && typeof body.op === 'string' && CLOSED_AUTH_OPS.has(body.op)) return closed();
    if (!body || typeof body.op !== 'string' || !AUTH_CUTOVER_OPS.has(body.op))
      return json({ ok: false, error: 'op not allowed' }, 400);
    const { encodeRpc } = await import('@ebda-src/repo');
    const authStub = ns.get(ns.idFromName(id.data)) as unknown as {
      authOp(
        storeId: string,
        op: string,
        argsJson: string
      ): Promise<{ ok: boolean; [k: string]: unknown }>;
    };
    const a = await authStub.authOp(id.data, body.op, encodeRpc(body.args ?? {}));
    return json(a, a.ok ? 200 : (a.status as number) || 500);
  }
  const stub = ns.get(ns.idFromName(id.data)) as unknown as {
    fetch(r: Request): Promise<Response>;
  };
  return stub.fetch(request);
}
