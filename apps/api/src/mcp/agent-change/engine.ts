import { withStore } from '@ebda/database';
import { AppError } from '../../middleware/error-handler';
import logger from '../../lib/logger';
import { lookupStore } from '../../lib/definer';
import { runInStoreTenantContext } from '../../lib/store-scoped-read';
import { liveKeyPrincipal, type MerchantAuth } from '../merchant-auth';
import {
  assertMerchantWriteEnabled,
  mapStoreScopeError,
  type WriteToolContext,
  type WriteToolSpec,
} from '../merchant-write';
import { assertMerchantMay, MerchantForbidden, writeMerchantAudit } from '../run-as-merchant';
import type { McpStore } from '../resolve-store';
import type { ZodRawShape } from 'zod/v3';
import { applyInverse, planFor, readLive, type ChangeClass, type Plan } from './adapters';
import { referencePriceOf } from './risk';
import {
  MCP_TOOL_PREFIX,
  PENDING_TTL_MS,
  UNDO_WINDOW_MS,
  bumpCounter,
  getApplied,
  getRequest,
  listApplied,
  listRequests,
  markUndone,
  moveRequest,
  putApplied,
  applyAssistantPrice,
  putRequest,
  sha,
  unmarkUndone,
  viewHashOf,
  type AgentApplied,
  type AgentMeta,
  type AgentRequest,
  type RequestStatus,
} from './journal';
import { REASON_TEXT, type Reason } from './risk';
import { loadAgentApprovalSettings } from './settings';

/**
 * The one place that decides what an assistant's write does (Ruling AGENT-MERCHANT-RULE-1; standard ai-agents section 2):
 *
 *   everyday reversible change  -> runs at once, is journaled, undo for 24 hours from the admin
 *   change that cannot be undone, but is everyday -> runs at once, journaled, the undo gap is stated
 *   large price drop, large coupon, zero price, open-ended coupon, many products in an hour,
 *   delete, cancel, refund, return decision -> NOTHING runs: a request waits for the merchant, signed in, inside your dashboard
 *
 * The decision uses only what the store holds now and the call's own arguments. A token handed back to the calling assistant is never an
 * approval: no path from an MCP key reaches `approve`. Thresholds come from the store's settings and are judged on the resulting state,
 * against the value at the start of the window, so splitting a change into small steps does not avoid them.
 */

type Spec = WriteToolSpec<ZodRawShape>;
const HOUR = 3600 * 1000;

const COUNTER_KEY = (storeId: string) => `mcpprod:${storeId}`;
/** The journal read's row cap (the DO clamps to 500). */
const APPLIED_WINDOW_CAP = 500;

async function envFor(storeId: string, now: number) {
  const settings = await loadAgentApprovalSettings(storeId);
  const since = now - settings.windowHours * HOUR;
  const rows = await listApplied(storeId, since, APPLIED_WINDOW_CAP);
  const applied = rows.filter(r => r.undoneAt === undefined && r.agent.state !== 'failed');
  // Oldest first (ties by id, the same order the Durable Object uses for the head): the value a field had at the START of the window is
  // the `before` of its oldest journaled change.
  applied.sort((a, b) => a.appliedAt - b.appliedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    settings,
    // Newest first and capped: a full page means the window's oldest changes (the baseline) may be cut off.
    windowComplete: rows.length < APPLIED_WINDOW_CAP,
    // For the CARD only (what the merchant is shown). An instant price change is judged by the Durable Object itself, in the same step
    // that writes it (`applyAssistantPrice`), never by this read.
    priceReference: (productId: string, key: string, live: number): number =>
      referencePriceOf(
        applied.filter(r => r.agent.productId === productId).map(r => r.agent.fields),
        key,
        live
      ),
  };
}

interface Assessment {
  cls: ChangeClass;
  plan: Plan;
  pending: boolean;
  reasons: Reason[];
  viewHash: string;
}

/** `count` = this is a real attempt (counts toward the many-products rule); a view for the admin never counts. */
async function assess(
  spec: Spec,
  args: unknown,
  ctx: WriteToolContext,
  now: number,
  count: boolean,
  env?: Awaited<ReturnType<typeof envFor>>
): Promise<Assessment> {
  env ??= await envFor(ctx.store.id, now);
  const { cls, plan } = await planFor(spec.name, ctx, args, env);
  const reasons = [...plan.reasons];
  if (cls !== 'pending' && reasons.length === 0 && plan.productChange && count) {
    // Per STORE and product change, never per key: several keys or several calls add up.
    const n = await bumpCounter(ctx.store.id, COUNTER_KEY(ctx.store.id), HOUR, now);
    if (n > env.settings.productsPerHour) reasons.push('many_products');
  }
  return {
    cls,
    plan,
    reasons,
    pending: cls === 'pending' || reasons.length > 0,
    viewHash: await viewHashOf(spec.name, args, plan.fields),
  };
}

const resourceIdOf = (spec: Spec, args: unknown, result: unknown): { resourceId?: string } => {
  const id = spec.audit.resourceId?.(args, result);
  return typeof id === 'string' && id ? { resourceId: id } : {};
};

const auditCtx = (spec: Spec, ctx: WriteToolContext, args: unknown, result?: unknown) => ({
  storeId: ctx.store.id,
  userId: ctx.auth.userId,
  tool: spec.name,
  actor: 'mcp' as const,
  audit: {
    action: spec.audit.action,
    resourceType: spec.audit.resourceType,
    resourceId: spec.audit.resourceId?.(args, result),
  },
  details: spec.audit.details?.(args, result),
  ip: ctx.auth.ip,
  userAgent: ctx.auth.userAgent,
  stamp: { keyId: ctx.auth.keyId },
});

/**
 * Errors thrown by a tool's own run. Part of the change may already have happened (a refund sent, its record not written), so a request
 * that fails here must never open again: a second approval would apply it twice.
 */
const RAN_AND_FAILED = new WeakSet<object>();
function ranAndFailed(err: unknown, tool: string): never {
  try {
    mapStoreScopeError(err, tool);
  } catch (mapped) {
    if (mapped !== null && typeof mapped === 'object') RAN_AND_FAILED.add(mapped);
    throw mapped;
  }
}

const unavailable = (tool: string, what: string) =>
  new Error(`UNAVAILABLE: ${tool} was NOT performed because ${what} could not be written. Retry.`);

/** Runs the change, journaled before and after, with the fail-closed audit intent. Used for an instant call and for an approved request. */
async function runAndJournal(
  spec: Spec,
  args: unknown,
  ctx: WriteToolContext,
  a: Pick<Assessment, 'cls' | 'plan' | 'reasons'>,
  now: number,
  link: { requestId?: string; approvedBy?: string; keyName?: string } = {}
): Promise<Record<string, unknown>> {
  const storeId = ctx.store.id;
  try {
    await writeMerchantAudit(
      auditCtx(spec, ctx, args),
      'intent',
      link.requestId ? { requestId: link.requestId, approvedBy: link.approvedBy } : undefined,
      true
    );
  } catch (err) {
    logger.error({ err, tool: spec.name }, '[mcp write] intent audit failed; write refused');
    throw unavailable(spec.name, 'the audit log');
  }

  const id = crypto.randomUUID();
  const meta: AgentMeta = {
    keyId: ctx.auth.keyId,
    keyName: link.keyName,
    tool: spec.name,
    label: a.plan.label,
    ...(a.plan.productId ? { productId: a.plan.productId } : {}),
    fields: a.plan.fields,
    reasons: a.reasons,
    state: 'applying',
    ...(link.requestId ? { requestId: link.requestId, approvedBy: link.approvedBy } : {}),
  };
  const base: AgentApplied = {
    id,
    storeId,
    previewId: link.requestId ?? '',
    userId: ctx.auth.userId,
    tool: MCP_TOOL_PREFIX + spec.name,
    inverse: null,
    undo: 'irreversible',
    etagAfter: '',
    appliedAt: now,
    agent: meta,
  };
  // Fail closed like the audit: no journal row, no change (an unjournaled price move would escape the rolling window).
  try {
    await putApplied(storeId, base);
  } catch (err) {
    logger.error({ err, tool: spec.name }, '[mcp write] journal write failed; write refused');
    throw unavailable(spec.name, 'the change journal');
  }

  let result: Record<string, unknown>;
  try {
    result = await spec.run(args, ctx);
  } catch (err) {
    await putApplied(storeId, { ...base, agent: { ...meta, state: 'failed' } }).catch(
      () => undefined
    );
    await markUndone(storeId, id, now).catch(() => undefined);
    await writeMerchantAudit(auditCtx(spec, ctx, args), 'failed', {
      error: err instanceof Error ? err.message : String(err),
    }).catch(auditErr =>
      logger.error({ err: auditErr, tool: spec.name }, '[mcp write] failed audit not written')
    );
    ranAndFailed(err, spec.name);
  }

  let inverse = null as Awaited<ReturnType<Plan['inverse']>>;
  let guard: Record<string, unknown> | undefined;
  if (a.cls === 'instant_undo') {
    try {
      inverse = await a.plan.inverse(result, ctx);
      guard = inverse ? await readLive(inverse, ctx) : undefined;
    } catch (err) {
      logger.error({ err, tool: spec.name }, '[mcp write] could not prepare the undo');
      inverse = null;
    }
  }
  const undoable = !!inverse && guard !== undefined;
  const final: AgentApplied = {
    ...base,
    inverse: undoable ? { tool: MCP_TOOL_PREFIX + spec.name, args: inverse } : null,
    undo: undoable ? 'reversible' : 'irreversible',
    etagAfter: undoable ? await sha(guard) : '',
    agent: {
      ...meta,
      ...resourceIdOf(spec, args, result),
      state: 'done',
      ...(undoable ? { guard } : {}),
      ...(!undoable
        ? { undoNote: a.plan.undoNote ?? 'No undo is available for this change.' }
        : {}),
    },
  };
  await putApplied(storeId, final).catch(err =>
    logger.error(
      { err, tool: spec.name },
      '[mcp write] final journal write failed; this change cannot be undone'
    )
  );
  // The change is applied: from here nothing may throw, or a caller that treats a throw as "not applied" (an approval
  // reopening its request, an assistant retrying the tool) would apply it a second time.
  await writeMerchantAudit(auditCtx(spec, ctx, args, result), 'completed', { changeId: id }).catch(
    err =>
      logger.error(
        { err, tool: spec.name, changeId: id },
        '[mcp write] completed audit failed after the change applied'
      )
  );
  return {
    ...result,
    change: {
      id,
      undoable,
      ...(undoable
        ? {
            undoUntil: new Date(now + UNDO_WINDOW_MS).toISOString(),
            undoWhere: 'Dashboard > Settings > Assistant activity',
          }
        : { note: final.agent.undoNote }),
    },
  };
}

const PRICE_KEYS = ['price', 'compareAtPrice'] as const;

/**
 * What an admin_update_product call does to prices: nothing judged ('none'), only prices ('price': the atomic step takes it), or a price
 * sent together with other fields ('bundled': it cannot be judged on its own, so the merchant decides). Clearing the compare-at price
 * (null) is not a price change.
 */
function priceChangeOf(
  spec: Spec,
  args: Record<string, unknown>
):
  | { kind: 'none' }
  | { kind: 'bundled' }
  | { kind: 'price'; changes: { price?: number; compareAtPrice?: number | null } } {
  if (spec.name !== 'admin_update_product') return { kind: 'none' };
  const changes = (args.changes ?? {}) as Record<string, unknown>;
  // the product schema adds `namePlaceholder: false` to every update that does not touch the name: not a change of the caller's
  const keys = Object.keys(changes).filter(
    k => changes[k] !== undefined && !(k === 'namePlaceholder' && changes[k] === false)
  );
  const priced = keys.filter(
    k =>
      (PRICE_KEYS as readonly string[]).includes(k) &&
      (typeof changes[k] === 'number' || (k === 'compareAtPrice' && changes[k] === null))
  );
  if (priced.length === 0) return { kind: 'none' };
  if (keys.some(k => !(PRICE_KEYS as readonly string[]).includes(k))) return { kind: 'bundled' };
  return {
    kind: 'price',
    changes: Object.fromEntries(priced.map(k => [k, changes[k]])) as {
      price?: number;
      compareAtPrice?: number | null;
    },
  };
}

/** The atomic price step (see `submitAgentWrite`): applied (with the answer for the tool) or refused with the reasons. */
async function applyPriceAtomically(
  spec: Spec,
  args: Record<string, unknown>,
  ctx: WriteToolContext,
  a: Assessment,
  changes: { price?: number; compareAtPrice?: number | null }
): Promise<
  { kind: 'applied'; result: Record<string, unknown> } | { kind: 'refused'; reasons: Reason[] }
> {
  const storeId = ctx.store.id;
  const productId = String(args.productId);
  const settings = await loadAgentApprovalSettings(storeId);
  // Fail closed like every write: no audit intent, no change.
  try {
    await writeMerchantAudit(auditCtx(spec, ctx, args), 'intent', undefined, true);
  } catch (err) {
    logger.error({ err, tool: spec.name }, '[mcp write] intent audit failed; write refused');
    throw unavailable(spec.name, 'the audit log');
  }
  const id = crypto.randomUUID();
  let ans: Awaited<ReturnType<typeof applyAssistantPrice>>;
  try {
    ans = await applyAssistantPrice(storeId, {
      storeId,
      productId,
      changes,
      priceDropPercent: settings.priceDropPercent,
      windowMs: settings.windowHours * HOUR,
      row: {
        id,
        storeId,
        previewId: '',
        userId: ctx.auth.userId,
        tool: MCP_TOOL_PREFIX + spec.name,
        agent: {
          keyId: ctx.auth.keyId,
          tool: spec.name,
          label: a.plan.label,
          reasons: [],
          ...resourceIdOf(spec, args, { productId }),
        },
      },
    });
  } catch (err) {
    logger.error({ err, tool: spec.name }, '[mcp write] atomic price step failed; write refused');
    throw unavailable(spec.name, 'the change journal');
  }
  if (ans.status === 'not_found')
    throw new AppError(404, 'CHANGE_TARGET_NOT_FOUND', 'That product was not found.');
  if (ans.status === 'invalid')
    throw new AppError(400, ans.code, 'That price change is not valid for this product.');
  if (ans.status === 'needs_approval') return { kind: 'refused', reasons: ans.reasons as Reason[] };

  // Applied: the Durable Object wrote the price and the journal row in one step. From here nothing may throw (the change is made).
  try {
    // loaded here, not at the top: the product service is only needed once a price was written
    const { ProductService } = await import('../../services/product.service.js');
    await ProductService.afterPriceWrite(storeId, productId, Object.keys(changes));
  } catch (err) {
    logger.error(
      { err, productId },
      '[mcp write] price written, but its cache / catalog event failed'
    );
  }
  await writeMerchantAudit(auditCtx(spec, ctx, args, { productId }), 'completed', {
    changeId: id,
  }).catch(err =>
    logger.error(
      { err, changeId: id },
      '[mcp write] completed audit failed after the price applied'
    )
  );
  return {
    kind: 'applied',
    result: {
      productId,
      name: ans.name,
      status: ans.productStatus,
      change: {
        id,
        undoable: true,
        undoUntil: new Date(ans.appliedAt + UNDO_WINDOW_MS).toISOString(),
        undoWhere: 'Dashboard > Settings > Assistant activity',
      },
    },
  };
}

const pendingAnswer = (r: AgentRequest) => ({
  status: 'pending_approval',
  requestId: r.id,
  reasons: r.agent.reasons.map(x => REASON_TEXT[x]),
  expiresAt: new Date(r.createdAt + PENDING_TTL_MS).toISOString(),
  message:
    'Waiting for your approval in your dashboard (Settings > Assistant activity). NOTHING WAS CHANGED. Tell the merchant it is waiting; ' +
    'do not repeat the request. Read the outcome later with admin_get_change_request.',
});

/** The entry point for every write tool (called by registerMerchantWriteTool after scope, store, switch and RBAC). */
export async function submitAgentWrite(
  spec: Spec,
  args: Record<string, unknown>,
  ctx: WriteToolContext
): Promise<Record<string, unknown>> {
  const now = Date.now();
  let a: Assessment;
  try {
    a = await assess(spec, args, ctx, now, true);
  } catch (err) {
    mapStoreScopeError(err, spec.name);
  }
  const price = priceChangeOf(spec, args);
  // A price sent together with other fields cannot be judged on its own: the merchant decides (send a price by itself).
  if (price.kind === 'bundled' && !a.pending)
    a = { ...a, pending: true, reasons: [...a.reasons, 'price_special'] };
  if (!a.pending) {
    if (price.kind !== 'price') return runAndJournal(spec, args, ctx, a, now);
    // An instant PRICE change is ONE atomic step inside the store's Durable Object: it reads the live price and the journal, judges, and
    // writes the price and the journal row together, so overlapping calls serialize there and none is judged against a stale picture.
    const done = await applyPriceAtomically(spec, args, ctx, a, price.changes);
    if (done.kind === 'applied') return done.result;
    a = { ...a, pending: true, reasons: done.reasons }; // the Durable Object refused: the merchant decides
  }

  // The same call repeated while it waits returns the open request, not a second one.
  const payloadHash = await sha({ tool: spec.name, args, key: ctx.auth.keyId });
  const open = await listRequests(ctx.store.id, now - PENDING_TTL_MS, 'open', 200);
  const dup = open.find(r => r.payloadHash === payloadHash && r.agent.keyId === ctx.auth.keyId);
  if (dup) return pendingAnswer(dup);

  try {
    await writeMerchantAudit(
      auditCtx(spec, ctx, args),
      'intent',
      { outcome: 'pending_approval' },
      true
    );
  } catch (err) {
    logger.error({ err, tool: spec.name }, '[mcp write] intent audit failed; request refused');
    throw unavailable(spec.name, 'the audit log');
  }
  const rec: AgentRequest = {
    id: crypto.randomUUID(),
    storeId: ctx.store.id,
    userId: ctx.auth.userId,
    turnId: `mcp:${ctx.auth.keyId}`,
    tool: MCP_TOOL_PREFIX + spec.name,
    args,
    draft: {
      summary: { ar: a.plan.label, en: a.plan.label },
      rows: [],
      affectedCount: 1,
      etag: a.viewHash,
      payload: {},
    } as never,
    policy: 'confirm',
    reasons: a.reasons,
    undo: 'irreversible',
    payloadHash,
    createdAt: now,
    releaseId: 'mcp',
    status: 'open',
    agent: {
      keyId: ctx.auth.keyId,
      tool: spec.name,
      label: a.plan.label,
      ...(a.plan.productId ? { productId: a.plan.productId } : {}),
      fields: a.plan.fields,
      reasons: a.reasons,
      ...(a.plan.undoNote ? { undoNote: a.plan.undoNote } : {}),
    },
  };
  try {
    await putRequest(ctx.store.id, rec);
  } catch (err) {
    logger.error({ err, tool: spec.name }, '[mcp write] could not store the request');
    throw unavailable(spec.name, 'the request');
  }
  return pendingAnswer(rec);
}

// ─── the merchant's side ────────────────────────────────────────────────────────────────────────

export interface Actor {
  userId: string;
  role: string;
  ip?: string;
  userAgent?: string;
}

const synthAuth = (storeId: string, keyId: string, actor: Actor): MerchantAuth =>
  ({
    token: '',
    clientId: 'approval',
    scopes: ['merchant:write', 'merchant:destructive'],
    keyId,
    userId: actor.userId,
    role: actor.role,
    storeId,
    ip: actor.ip,
    userAgent: actor.userAgent,
  }) as MerchantAuth;

const ctxFor = (store: McpStore, auth: MerchantAuth): WriteToolContext => ({
  store,
  auth,
  inStore: fn => runInStoreTenantContext(store.id, fn),
});

const gateOf = (spec: Spec, storeId: string, userId: string, role: string) => ({
  storeId,
  userId,
  role,
  tool: spec.name,
  permission: spec.permission,
  roles: spec.roles,
  feature: spec.feature,
});

async function assertStoreActive(storeId: string): Promise<void> {
  if (!(await lookupStore({ id: storeId }, ['active'])))
    throw new AppError(409, 'STORE_NOT_ACTIVE', 'This store is not active.');
}

/** A request whose key was revoked, expired or lost its owner or membership is dead: it can never be applied. */
async function closeIfDead(
  storeId: string,
  r: AgentRequest,
  principalOf: (keyId: string) => ReturnType<typeof liveKeyPrincipal> = k =>
    liveKeyPrincipal(storeId, k)
): Promise<'ok' | 'void' | 'expired'> {
  if (r.status !== 'open') return 'ok';
  if (Date.now() - r.createdAt > PENDING_TTL_MS) {
    await moveRequest(storeId, r.id, 'open', 'expired');
    return 'expired';
  }
  if (!(await principalOf(r.agent.keyId))) {
    await moveRequest(storeId, r.id, 'open', 'void');
    return 'void';
  }
  return 'ok';
}

interface RequestView {
  id: string;
  tool: string;
  label: string;
  keyId: string;
  keyName?: string;
  createdAt: number;
  expiresAt: number;
  reasons: Reason[];
  fields: Record<string, { before: unknown; after: unknown }>;
  viewHash: string | null;
  /** 'ready' = the live values are shown; 'target_missing' = the record is gone. */
  state: 'ready' | 'target_missing';
  undoNote?: string;
}

interface ChangeView {
  id: string;
  tool: string;
  label: string;
  keyId: string;
  keyName?: string;
  at: number;
  fields: Record<string, { before: unknown; after: unknown }>;
  undoable: boolean;
  undoUntil: number | null;
  undoneAt: number | null;
  undoNote?: string;
  approvedBy?: string;
  failed: boolean;
}

const KEY_NAMES = async (storeId: string, ids: string[]): Promise<Map<string, string>> => {
  if (!ids.length) return new Map();
  const rows = await withStore(storeId, tx =>
    tx.merchantApiKey.findMany({
      where: { storeId, id: { in: [...new Set(ids)] } },
      select: { id: true, name: true },
    })
  );
  return new Map(rows.map(r => [r.id, r.name]));
};

export async function agentActivityView(
  storeId: string,
  store: McpStore,
  getSpec: (name: string) => Spec | undefined
): Promise<{
  pending: RequestView[];
  changes: ChangeView[];
  decided: Array<{
    id: string;
    label: string;
    tool: string;
    status: RequestStatus;
    at: number;
    keyId: string;
    keyName?: string;
  }>;
}> {
  const now = Date.now();
  const recs = await listRequests(storeId, now - 7 * 24 * HOUR, null, 100);
  const open: AgentRequest[] = [];
  const decided: AgentRequest[] = [];
  // One key-owner lookup per key, not per request: the list and its views share it.
  const principals = new Map<string, ReturnType<typeof liveKeyPrincipal>>();
  const principalOf = (keyId: string) => {
    let p = principals.get(keyId);
    if (!p) principals.set(keyId, (p = liveKeyPrincipal(storeId, keyId)));
    return p;
  };
  for (const r of recs) {
    if (r.status === 'open') {
      const dead = await closeIfDead(storeId, r, principalOf);
      if (dead === 'ok') open.push(r);
      else decided.push({ ...r, status: dead }); // expired shows as expired, a dead key as void
    } else decided.push(r);
  }
  const applied = (await listApplied(storeId, now - 7 * 24 * HOUR, 200)).filter(
    r => r.agent.state !== 'failed'
  );
  const names = await KEY_NAMES(
    storeId,
    [...recs, ...applied].map(r => r.agent.keyId)
  );

  const pending: RequestView[] = [];
  // One read of the settings and the journal window for the whole list, not one per waiting request.
  const env = open.length ? await envFor(storeId, now) : undefined;
  for (const r of open) {
    const spec = getSpec(r.agent.tool);
    let view: RequestView = {
      id: r.id,
      tool: r.agent.tool,
      label: r.agent.label,
      keyId: r.agent.keyId,
      keyName: names.get(r.agent.keyId),
      createdAt: r.createdAt,
      expiresAt: r.createdAt + PENDING_TTL_MS,
      reasons: r.agent.reasons,
      fields: r.agent.fields,
      viewHash: null,
      state: 'target_missing',
      ...(r.agent.undoNote ? { undoNote: r.agent.undoNote } : {}),
    };
    if (spec) {
      try {
        // The values shown are read from the store NOW, not the ones the assistant or the request carried.
        const principal = await principalOf(r.agent.keyId);
        const ctx = ctxFor(
          store,
          synthAuth(storeId, r.agent.keyId, {
            userId: principal?.userId ?? r.userId,
            role: principal?.role ?? 'staff',
          })
        );
        const a = await assess(spec, r.args as Record<string, unknown>, ctx, now, false, env);
        view = { ...view, fields: a.plan.fields, viewHash: a.viewHash, state: 'ready' };
      } catch (err) {
        logger.warn({ err, requestId: r.id }, '[agent-activity] request target unreadable');
      }
    }
    pending.push(view);
  }

  const changes: ChangeView[] = applied.map(r => ({
    id: r.id,
    tool: r.agent.tool,
    label: r.agent.label,
    keyId: r.agent.keyId,
    keyName: names.get(r.agent.keyId),
    at: r.appliedAt,
    fields: r.agent.fields,
    undoable: !!r.inverse && r.undoneAt === undefined && now - r.appliedAt <= UNDO_WINDOW_MS,
    undoUntil: r.inverse ? r.appliedAt + UNDO_WINDOW_MS : null,
    undoneAt: r.undoneAt ?? null,
    ...(r.agent.undoNote ? { undoNote: r.agent.undoNote } : {}),
    ...(r.agent.approvedBy ? { approvedBy: r.agent.approvedBy } : {}),
    failed: false,
  }));
  return {
    pending,
    changes,
    decided: decided.map(r => ({
      id: r.id,
      label: r.agent.label,
      tool: r.agent.tool,
      status: r.status,
      at: r.agent.decidedAt ?? r.createdAt,
      keyId: r.agent.keyId,
      keyName: names.get(r.agent.keyId),
    })),
  };
}

type ApproveResult =
  | { status: 'applied'; changeId: string; result: Record<string, unknown> }
  | { status: 'changed'; view: RequestView }
  | { status: 'gone'; reason: 'void' | 'expired' | 'not_open' | 'not_found' };

/** Approve: re-read the store, refuse (with fresh values) if what the merchant saw is not what is there now, then apply once. */
export async function approveRequest(
  store: McpStore,
  requestId: string,
  seenHash: string,
  actor: Actor,
  getSpec: (name: string) => Spec | undefined
): Promise<ApproveResult> {
  const storeId = store.id;
  const r = await getRequest(storeId, requestId);
  if (!r) return { status: 'gone', reason: 'not_found' };
  if (r.status !== 'open') return { status: 'gone', reason: 'not_open' };
  const dead = await closeIfDead(storeId, r);
  if (dead !== 'ok') return { status: 'gone', reason: dead };
  await assertStoreActive(storeId);

  const spec = getSpec(r.agent.tool);
  if (!spec) return { status: 'gone', reason: 'not_found' };
  const principal = (await liveKeyPrincipal(storeId, r.agent.keyId))!;

  // The assistant never has more rights than the person who connected it, and the approver needs the right too.
  try {
    await assertMerchantWriteEnabled(storeId, spec.name);
    await assertMerchantMay(gateOf(spec, storeId, principal.userId, principal.role));
    spec.extraAuthorize?.(r.args, { role: principal.role } as MerchantAuth);
  } catch (err) {
    // Only a refusal voids the request; a transient failure (a DB blip) leaves it open for the next click.
    if (!isRefusal(err)) throw err;
    await moveRequest(storeId, r.id, 'open', 'void');
    throw new AppError(
      403,
      'KEY_OWNER_NOT_ALLOWED',
      err instanceof Error ? err.message : 'Not allowed'
    );
  }
  await assertMerchantMay(gateOf(spec, storeId, actor.userId, actor.role));

  const ctx = ctxFor(store, synthAuth(storeId, r.agent.keyId, actor));
  const now = Date.now();
  let a: Assessment;
  try {
    a = await assess(spec, r.args as Record<string, unknown>, ctx, now, false);
  } catch (err) {
    throw httpError(err);
  }
  if (a.viewHash !== seenHash) {
    return {
      status: 'changed',
      view: {
        id: r.id,
        tool: r.agent.tool,
        label: a.plan.label,
        keyId: r.agent.keyId,
        createdAt: r.createdAt,
        expiresAt: r.createdAt + PENDING_TTL_MS,
        reasons: r.agent.reasons,
        fields: a.plan.fields,
        viewHash: a.viewHash,
        state: 'ready',
      },
    };
  }
  if (!(await moveRequest(storeId, r.id, 'open', 'applying')))
    return { status: 'gone', reason: 'not_open' };
  let result: Record<string, unknown>;
  try {
    result = await runAndJournal(spec, r.args as Record<string, unknown>, ctx, a, now, {
      requestId: r.id,
      approvedBy: actor.userId,
      keyName: principal.name,
    });
  } catch (err) {
    // Before the run (audit or journal unavailable) nothing changed, so the request may open again. A throw FROM the run may follow a
    // partial change: the request closes for good as 'failed', and the merchant checks the record before asking again.
    const ran = err !== null && typeof err === 'object' && RAN_AND_FAILED.has(err);
    await moveRequest(storeId, r.id, 'applying', ran ? 'failed' : 'open').catch(moveErr =>
      logger.error({ err: moveErr, requestId: r.id }, '[mcp write] request state not updated')
    );
    if (ran)
      await putRequest(storeId, {
        ...r,
        status: 'failed',
        agent: { ...r.agent, decidedBy: actor.userId, decidedAt: now },
      }).catch(putErr =>
        logger.error({ err: putErr, requestId: r.id }, '[mcp write] failed request not recorded')
      );
    throw httpError(err);
  }
  const changeId = (result.change as { id: string }).id;
  // Applied: the request never opens again, even if recording the decision fails (a second approve would apply it twice).
  await putRequest(storeId, {
    ...r,
    status: 'applied',
    agent: { ...r.agent, decidedBy: actor.userId, decidedAt: now, appliedId: changeId },
  }).catch(err =>
    logger.error(
      { err, requestId: r.id, changeId },
      '[mcp write] applied, but the request record was not updated'
    )
  );
  return { status: 'applied', changeId, result };
}

/**
 * The approval runs on an HTTP route, not an MCP call: the tool-facing plain errors (FORBIDDEN: / UNAVAILABLE:) become AppErrors so the
 * merchant gets a 404 / 503 with the reason, not a 500.
 */
function httpError(err: unknown): unknown {
  if (!(err instanceof Error) || err instanceof AppError) return err;
  if (err.message.startsWith('FORBIDDEN:'))
    return new AppError(404, 'CHANGE_TARGET_NOT_FOUND', err.message);
  if (err.message.startsWith('UNAVAILABLE:'))
    return new AppError(503, 'CHANGE_NOT_RECORDED', err.message);
  return err;
}

/** A permission or plan refusal (the FORBIDDEN errors of the write gate), as opposed to an infrastructure failure. */
const isRefusal = (err: unknown): boolean =>
  err instanceof MerchantForbidden ||
  (err instanceof AppError && err.statusCode === 403) ||
  (err instanceof Error && err.message.startsWith('FORBIDDEN:'));

export async function rejectRequest(
  storeId: string,
  requestId: string,
  actor: Actor
): Promise<'rejected' | 'not_open' | 'not_found'> {
  const r = await getRequest(storeId, requestId);
  if (!r) return 'not_found';
  if (!(await moveRequest(storeId, r.id, 'open', 'rejected'))) return 'not_open';
  await putRequest(storeId, {
    ...r,
    status: 'rejected',
    agent: { ...r.agent, decidedBy: actor.userId, decidedAt: Date.now() },
  });
  return 'rejected';
}

export type UndoResult =
  | { status: 'undone' }
  | { status: 'changed_since'; fields: string[] }
  | { status: 'unavailable'; reason: 'not_found' | 'already_undone' | 'expired' | 'no_undo' };

/** Undo within 24 hours. Refused, writing nothing, if a field it would restore was changed since (by hand or by another change). */
export async function undoChange(
  store: McpStore,
  changeId: string,
  actor: Actor,
  getSpec: (name: string) => Spec | undefined
): Promise<UndoResult> {
  const storeId = store.id;
  const rec = (await getApplied(storeId, changeId)) as AgentApplied | null;
  if (!rec || rec.agent.state === 'failed') return { status: 'unavailable', reason: 'not_found' };
  if (rec.undoneAt !== undefined) return { status: 'unavailable', reason: 'already_undone' };
  if (!rec.inverse || rec.undo === 'irreversible')
    return { status: 'unavailable', reason: 'no_undo' };
  if (Date.now() - rec.appliedAt > UNDO_WINDOW_MS)
    return { status: 'unavailable', reason: 'expired' };

  const spec = getSpec(rec.agent.tool);
  if (!spec) return { status: 'unavailable', reason: 'not_found' };
  await assertStoreActive(storeId);
  await assertMerchantMay(gateOf(spec, storeId, actor.userId, actor.role)); // undo is an action: the person needs the right too
  const ctx = ctxFor(store, synthAuth(storeId, rec.agent.keyId, actor));
  const inv = (rec.inverse as { args: Parameters<typeof applyInverse>[0] }).args;

  const live = await readLive(inv, ctx);
  const guard = rec.agent.guard ?? {};
  const changed: string[] = [];
  for (const k of Object.keys(guard))
    if ((await sha(live[k])) !== (await sha(guard[k]))) changed.push(k);
  if (changed.length) return { status: 'changed_since', fields: changed };

  if (!(await markUndone(storeId, changeId, Date.now())))
    return { status: 'unavailable', reason: 'already_undone' };
  try {
    await applyInverse(inv, ctx);
  } catch (err) {
    await unmarkUndone(storeId, changeId).catch(() => undefined);
    throw err;
  }
  await writeMerchantAudit(
    {
      storeId,
      userId: actor.userId,
      tool: spec.name,
      actor: 'mcp',
      audit: {
        action: `${spec.audit.action}.undone`,
        resourceType: spec.audit.resourceType,
        resourceId: rec.agent.resourceId ?? rec.agent.productId,
      },
      ip: actor.ip,
      userAgent: actor.userAgent,
      stamp: { keyId: rec.agent.keyId },
    },
    'completed',
    { changeId, undoneBy: actor.userId }
  );
  return { status: 'undone' };
}

/** What an assistant may learn about its own request. */
export async function requestOutcome(
  storeId: string,
  keyId: string,
  requestId: string
): Promise<Record<string, unknown> | null> {
  const r = await getRequest(storeId, requestId);
  if (!r || r.agent.keyId !== keyId) return null; // another key's request is a plain "not found"
  if (r.status === 'open') await closeIfDead(storeId, r);
  const fresh = (await getRequest(storeId, requestId)) ?? r;
  const text: Record<RequestStatus, string> = {
    open: 'waiting_for_approval',
    applying: 'waiting_for_approval',
    applied: 'approved_and_applied',
    rejected: 'rejected_by_merchant',
    expired: 'expired_not_applied',
    void: 'cancelled_not_applied',
    failed: 'failed_while_applying',
  };
  return {
    requestId: fresh.id,
    tool: fresh.agent.tool,
    status: text[fresh.status],
    createdAt: new Date(fresh.createdAt).toISOString(),
    ...(fresh.agent.decidedAt ? { decidedAt: new Date(fresh.agent.decidedAt).toISOString() } : {}),
    note:
      fresh.status === 'applied'
        ? 'The merchant approved it and it was applied.'
        : fresh.status === 'open' || fresh.status === 'applying'
          ? 'Still waiting for the merchant in your dashboard. Nothing was changed.'
          : fresh.status === 'failed'
            ? 'The merchant approved it, but it failed while applying and part of it may have happened. Do not ask again until the merchant has checked the record.'
            : 'Nothing was changed.',
  };
}
