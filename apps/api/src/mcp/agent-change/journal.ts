import { canonicalJson, sha256Hex, UNDO_WINDOW_MS } from '@ebda/shared/smart-layer';
import type { AppliedRecord, PreviewRecord } from '@ebda/shared/smart-layer';
import type { AssistantPriceAnswer, AssistantPriceCall } from '@ebda-src/repo';
import { storeSmartLayer } from '../../lib/repo-factory';
import type { FieldChange } from './adapters';
import type { Reason } from './risk';

/**
 * The assistant-change journal. It is the store's EXISTING journal (the Durable Object tables `sl_applied` / `sl_previews` the in-product
 * assistant already writes to, with their 24-hour undo window, 90-day retention and store-erasure), not a second one. An MCP row is told
 * apart by its tool name `mcp:<tool>`; the engine's own approve / undo / confirm functions are NOT used (they gate on the in-product
 * assistant's mode and a same-user token), so these rows are only ever read and moved by this module and its routes.
 *
 * A request waiting for approval is a `PreviewRecord` (`status: 'open'`); a change that was made is an `AppliedRecord`.
 * Everything specific to an assistant change rides in `agent`.
 */
export const MCP_TOOL_PREFIX = 'mcp:';
/** A pending request is dropped (never applied) after this long. */
// pq-allow(unused-export): a test seam, the workerd test moves the clock past it
export const PENDING_TTL_MS = 24 * 3600 * 1000;
export { UNDO_WINDOW_MS };

/** 'failed': the approved change threw while it ran, so part of it may have happened; it never opens again. */
export type RequestStatus =
  | 'open'
  | 'applying'
  | 'applied'
  | 'rejected'
  | 'expired'
  | 'void'
  | 'failed';

export interface AgentMeta {
  keyId: string;
  keyName?: string;
  tool: string;
  label: string;
  productId?: string;
  fields: Record<string, FieldChange>;
  reasons: Reason[];
  /** 'applying' until the change returned; 'failed' when it threw (a failed row is inert and hidden). */
  state?: 'applying' | 'done' | 'failed';
  /** The live values of the restored fields right after the change; an undo is refused if they differ. */
  guard?: Record<string, unknown>;
  undoNote?: string;
  /** The audited record id (`spec.audit.resourceId`): a coupon change has no productId, and its undo audit still names the coupon. */
  resourceId?: string;
  /** Pending request that this change came from, and who approved it. */
  requestId?: string;
  approvedBy?: string;
  /** Outcome fields on a decided request. */
  decidedBy?: string;
  decidedAt?: number;
  appliedId?: string;
}

export type AgentApplied = AppliedRecord & { agent: AgentMeta };
export type AgentRequest = Omit<PreviewRecord, 'status'> & {
  status: RequestStatus;
  agent: AgentMeta;
};

type Call = (op: string, args: unknown[]) => Promise<unknown>;
const call = async (storeId: string): Promise<Call> => (await storeSmartLayer(storeId)) as Call;

/**
 * A Date has no own keys, so the vendored `canonicalJson` turns every Date into `{}` and two different dates hash the same
 * (a coupon's `expiresAt` changed under the merchant would look unchanged). Dates become ISO strings first; the vendored
 * foundation file is not edited here (it lands in ebda-foundation first).
 */
const withIsoDates = (v: unknown): unknown => {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (Array.isArray(v)) return v.map(withIsoDates);
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withIsoDates(x)]));
  return v;
};

export const sha = async (v: unknown): Promise<string> =>
  sha256Hex(canonicalJson(withIsoDates(v ?? null)));

/** What the merchant saw: the call and the REAL values before it. Approve must send this back unchanged, or the merchant is shown the new values instead. */
export const viewHashOf = (tool: string, args: unknown, fields: Record<string, FieldChange>) =>
  sha({
    tool,
    args,
    before: Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.before])),
    // Money the card shows as the OUTCOME (a refund amount, its wallet share, an order total) sits in `after`. It is bound to the
    // approval too: if the amount differs when the merchant approves, the hash differs and approve answers 409 with the new card.
    shownMoney: Object.fromEntries(
      Object.entries(fields)
        .filter(([k]) => SHOWN_MONEY_KEYS.has(k))
        .map(([k, f]) => [k, f.after])
    ),
  });

/** The money fields whose `after` is part of what the merchant approves (adapters: admin_complete_return, admin_cancel_order). */
const SHOWN_MONEY_KEYS: ReadonlySet<string> = new Set(['refundAmount', 'walletShare', 'total']);

export async function putApplied(storeId: string, r: AgentApplied): Promise<void> {
  await (
    await call(storeId)
  )('putApplied', [r]);
}
/**
 * An assistant price change as ONE atomic step inside the store's Durable Object: it reads the live price and the journal, judges, and
 * either answers "needs approval" (nothing written) or writes the product price and the journal row together (`applyAssistantPrice`).
 */
export async function applyAssistantPrice(
  storeId: string,
  a: AssistantPriceCall
): Promise<AssistantPriceAnswer> {
  return (await (
    await call(storeId)
  )('applyAssistantPrice', [a])) as AssistantPriceAnswer;
}
export async function getApplied(storeId: string, id: string): Promise<AgentApplied | null> {
  const r = (await (await call(storeId))('getApplied', [storeId, id])) as AgentApplied | null;
  return r && r.tool.startsWith(MCP_TOOL_PREFIX) ? r : null;
}
export async function markUndone(storeId: string, id: string, now: number): Promise<boolean> {
  return (await (
    await call(storeId)
  )('markUndone', [storeId, id, now])) as boolean;
}
export async function unmarkUndone(storeId: string, id: string): Promise<boolean> {
  return (await (
    await call(storeId)
  )('unmarkUndone', [storeId, id])) as boolean;
}
export async function listApplied(
  storeId: string,
  since: number,
  limit = 200
): Promise<AgentApplied[]> {
  return (await (
    await call(storeId)
  )('listAgentApplied', [storeId, since, limit])) as AgentApplied[];
}

export async function putRequest(storeId: string, r: AgentRequest): Promise<void> {
  await (
    await call(storeId)
  )('putPreview', [r]);
}
export async function getRequest(storeId: string, id: string): Promise<AgentRequest | null> {
  const r = (await (await call(storeId))('getPreview', [storeId, id])) as AgentRequest | null;
  return r && r.tool.startsWith(MCP_TOOL_PREFIX) ? r : null;
}
export async function listRequests(
  storeId: string,
  since: number,
  status: RequestStatus | null,
  limit = 100
): Promise<AgentRequest[]> {
  return (await (
    await call(storeId)
  )('listAgentPreviews', [storeId, since, status, limit])) as AgentRequest[];
}
/** Compare-and-set on the request status; exactly one caller wins. */
export async function moveRequest(
  storeId: string,
  id: string,
  from: RequestStatus,
  to: RequestStatus
): Promise<boolean> {
  return (await (
    await call(storeId)
  )('transitionPreview', [storeId, id, from, to])) as boolean;
}
/** Sliding-window hit counter (one row per hit). Returns the count including this hit. */
export async function bumpCounter(
  storeId: string,
  key: string,
  windowMs: number,
  now: number
): Promise<number> {
  return (await (
    await call(storeId)
  )('bump', [key, windowMs, now])) as number;
}
