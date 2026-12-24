import { randomUUID } from 'node:crypto';
import { STORE_DELETION_HOLD_NOTE } from '@ebda/shared';
import { AppError } from '../middleware/error-handler';
import { dayAr } from './billing/cancelled-until';
import { storeDeletionHeld } from '../config/store-deletion-hold';
import logger from '../lib/logger';
import {
  consumeConfirmToken,
  hashConfirmArgs,
  signConfirmToken,
  verifyConfirmToken,
} from '../mcp/merchant-confirm-token';

/**
 * Owner-initiated store deletion (SELF-SERVICE gap A11, Ruling STORE-LIFECYCLE-1).
 *
 * preview  -> guards (named reasons) + a server-issued single-use confirm token bound to (store, user, slug).
 * schedule -> token verified AND consumed, typed slug must match, guards re-checked, a `pending` request 14 days out.
 * cancel   -> owner, any time while pending.
 * execute  -> run by the `store-deletion-execute` job after the window: guards re-checked, then `StoreService.delete`
 *             (which itself refuses on money in flight, archives the fiscal records and anonymises the personal data).
 *
 * Owner = `store.ownerId === userId`. Staff, store admins who are not the owner and every other store get 403 / 404.
 * `DELETE /stores/:id` (super_admin: support / test stores) is untouched and has no cooling-off.
 */
const COOLING_OFF_MS = 14 * 86_400_000;
const DELETION_TOOL = 'store.delete';
const EXPORT_TOOL = 'store.export';
/** The confirm token is bound to the signed-in owner session, not to an API key (the MCP key slot is unused here). */
const KEY_SLOT = 'owner-session';

type DeletionState = 'pending' | 'executing' | 'cancelled' | 'executed';
export interface DeletionRequest {
  id: string;
  requestedBy: string;
  requestedAt: string;
  executeAfter: string;
  state: DeletionState;
  cancelledAt?: string;
  cancelledBy?: string;
  /** Set when the system (not a person) cancelled it, e.g. the store changed owner during the window. */
  voidedReason?: 'owner_changed';
  executedAt?: string;
  /** Why the last execution attempt was refused or failed (the request stays pending and is re-checked). */
  lastBlock?: { code: string; at: string; reason?: string };
  /**
   * LEGAL-STOP-1223: made or found while shop deletion was held. It never runs by itself, also after the hold is lifted:
   * Ahmad decides which waiting requests go on, and clearing this is that step.
   */
  heldAt?: string;
  /**
   * Why this request waits, when it does (Ruling ACCOUNT-CLOSE-2, designed around LEGAL-STOP-1223):
   * `legal` - the platform holds shop deletion for a legal matter: it never runs by itself and the release route cannot lift it.
   * `platform` - we suspended the store, so the owner may ask and only a super admin lets it go ahead (`releaseHeldDeletion`).
   * Absent: not held. A request made under the legal hold keeps `legal` even after that hold is lifted, exactly like `heldAt`.
   */
  holdReason?: 'legal' | 'platform';
  /** The super admin who released a `platform` hold, and when. A released request runs on its own date. */
  releasedAt?: string;
  releasedBy?: string;
  /** How many times a failed execution was put back and re-queued (capped at MAX_EXECUTION_RECOVERIES). */
  recoveries?: number;
}
interface DeletionStore {
  id: string;
  name: string;
  slug: string;
  ownerId: string | null;
  /** We suspended it, or nobody knows why it is suspended (store-suspender.ts): its deletion waits for our approval. */
  heldByPlatform: boolean;
  deletionRequest: DeletionRequest | null;
}
interface GuardReason {
  code:
    | 'STORE_SUSPENDED_BY_PLATFORM'
    | 'STORE_HAS_MONEY_IN_FLIGHT'
    | 'STORE_HAS_BILLED_SUBSCRIPTION'
    | 'STORE_IS_BILLING_PARENT'
    | 'ERASURE_NOT_ENABLED'
    | 'STORE_DELETION_ON_HOLD'
    | 'FISCAL_ARCHIVE_FAILED';
  message: string;
  details?: Record<string, number | string>;
}

/**
 * The durable "deleted, erasure pending" marker (platform D1, keyed by store id; it names the request). Written BEFORE the delete runs:
 * once the store row is gone nothing else records that the PDPL erasure still has steps to do, so a retry that finds the store gone
 * would otherwise report success with personal data left. `complete` is written only after every step succeeded.
 */
export interface ErasureMarker {
  storeId: string;
  requestId: string;
  requestedBy: string;
  storeName: string;
  slug: string;
  /** The store's custom domain at the time of the delete (its cached lookup is evicted on a resumed run too). */
  domain?: string | null;
  wasOnDo: boolean;
  state: 'pending' | 'complete';
  at: string;
  /** What is done of the two steps after the seal. Absent on a marker sealed before these steps were tracked. */
  tail?: { recorded: boolean; told: boolean };
}

export interface DeletionDeps {
  now(): number;
  /** The erasure marker: `begin` before the delete, `resume` re-runs the (idempotent) steps and throws on any failure, `complete` seals it. */
  erasure: {
    begin(info: {
      storeId: string;
      requestId: string;
      requestedBy: string;
      storeName: string;
      slug: string;
    }): Promise<void>;
    read(storeId: string): Promise<ErasureMarker | null>;
    /** True once the delete COMMITTED: the directory row is retired or gone (a pending marker alone only means a delete was begun). */
    deleteCommitted(storeId: string): Promise<boolean>;
    resume(marker: ErasureMarker): Promise<void>;
    complete(marker: ErasureMarker): Promise<void>;
    /** Notes on the sealed marker what is done of the steps after the seal. */
    noteTail(marker: ErasureMarker, tail: { recorded: boolean; told: boolean }): Promise<void>;
    /** Whether the audit log already holds this deletion's record (asked only for a marker without `tail`). */
    hasRecord(marker: ErasureMarker): Promise<boolean>;
  };
  loadStore(storeId: string): Promise<DeletionStore | null>;
  /** First write of a request (nothing pending exists, so nothing to race). */
  saveRequest(storeId: string, request: DeletionRequest | null): Promise<void>;
  /**
   * Compare-and-set of an EXISTING request: writes `to` only while the stored request still has `from.id` and `from.state`.
   * False = somebody else moved it first (a cancel, an execution claim). Atomic on Postgres (one conditional UPDATE) and on a
   * Durable Object store (the precondition is checked inside the StoreDO's own transaction, see the ruling).
   */
  transition(
    storeId: string,
    from: { id: string; state: DeletionState },
    to: DeletionRequest
  ): Promise<boolean>;
  /** Counts of money in flight, or null when there is none (or it cannot be read before execution, see the ruling). */
  moneyInFlight(storeId: string): Promise<Record<string, number> | null>;
  hasBilledSubscription(storeId: string): Promise<boolean>;
  /** The day a CANCELLED subscription stops blocking; null while it is not cancelled. */
  billedUntil?(storeId: string): Promise<Date | null>;
  isBillingParentWithSiblings(store: DeletionStore): Promise<boolean>;
  /** The OWNER's request runs the delete (not a super_admin): `requestId` names the request in the delete's own audit trail. */
  deleteStore(storeId: string, actorUserId: string, requestId: string): Promise<void>;
  /**
   * True when this store's deletion would need the PDPL erasure step (a Durable Object store: its people are anonymised after the
   * delete) and `PDPL_CF_ERASURE_ENABLED` is not "true". Ruling DEL-FLAG-1: such a deletion is refused, never run without erasure.
   */
  erasureBlocked(storeId: string): Promise<boolean>;
  /** The owner's current address (identity service), or null. The request never stores an address. */
  ownerEmail(userId: string): Promise<string | null>;
  audit(entry: {
    action: string;
    userId: string;
    storeId: string;
    /** The store row is already deleted: the audit row cannot point at it (no FK), the id travels as the resource id. */
    storeGone?: boolean;
    details?: Record<string, unknown>;
    /** The same action and key is one row, however often it is written. `at`: when it happened, if that is not now. */
    once?: { key: string; at?: string };
  }): Promise<void>;
  /** `id` makes the send idempotent: a second send with the same id is dropped by the queue (used where a handler can run twice). */
  emit(name: string, data: Record<string, unknown>, opts?: { id?: string }): Promise<void>;
  notifyOwner(
    kind: 'scheduled' | 'held' | 'cancelled' | 'executed' | 'voided' | 'exported',
    info: { to: string | null; storeName: string; slug: string; executeAfter?: string }
  ): Promise<void>;
}

const REASON_MESSAGES: Record<GuardReason['code'], string> = {
  STORE_SUSPENDED_BY_PLATFORM:
    'المتجر ده موقوف من ابدأ ستور، فمش هيتمسح غير لما فريقنا يوافق. كلّم الدعم.',
  STORE_HAS_MONEY_IN_FLIGHT:
    'المتجر لسه عليه فلوس في الطريق (طلبات مدفوعة ما اتسلمتش، تحويلات مستنية تأكيد، مرتجعات مفتوحة، دفع عند الاستلام ما اتسواش أو نزاع على دفع). خلّصها الأول وبعدين جرّب تاني.',
  STORE_HAS_BILLED_SUBSCRIPTION:
    'اشتراك المتجر لسه شغال. لو لسه ما لغيتوش، الغيه من صفحة الفوترة ولما مدته تخلص جرّب تاني. ولو لغيته ومدته خلصت، ممكن يكون فيه إيصال لسه بنراجعه؛ جرّب تاني بعد ما نرد عليك.',
  STORE_IS_BILLING_PARENT:
    'ده المتجر الرئيسي اللي بيتحاسب عليه وعندك متاجر تانية. عشان تمسحه لازم تمسح متاجرك التانية الأول، لأن الفوترة مش بتتنقل لمتجر تاني.',
  ERASURE_NOT_ENABLED:
    'حذف المتجر لسه ماتفعّلش على المنصة، فمحدش اتمسحله حاجة. هنكمّل طلبك مع الدعم أول ما يتفعّل.',
  STORE_DELETION_ON_HOLD:
    'مسح المتاجر متوقف دلوقتي على المنصة، فمفيش أي حاجة اتمسحت. طلبك متسجل وتقدر تلغيه في أي وقت.',
  FISCAL_ARCHIVE_FAILED:
    'مقدرناش نحفظ السجلات الضريبية للمتجر قبل الحذف، فالحذف اتأجل. هنحاول تاني أوتوماتيك.',
};

export async function assertStoreOwner(
  deps: DeletionDeps,
  storeId: string,
  userId: string,
  /** `super_admin` passes only where the caller allows it (read + cancel): the platform override, annotated at each call. */
  allowSuperAdmin?: { role?: string }
): Promise<DeletionStore> {
  const store = await deps.loadStore(storeId);
  if (!store) throw new AppError(404, 'NOT_FOUND', 'Store not found');
  // Owner only: staff and store admins who are not the owner are refused (the delete is the owner's decision).
  if (allowSuperAdmin?.role === 'super_admin') return store;
  if (!store.ownerId || store.ownerId !== userId) {
    throw new AppError(403, 'OWNER_ONLY', 'Only the store owner can do this');
  }
  return store;
}

async function evaluateGuards(deps: DeletionDeps, store: DeletionStore): Promise<GuardReason[]> {
  const reasons: GuardReason[] = [];
  // Here and not on the route: we may suspend the store during the 14 days, and the job has no route.
  // A store WE suspended is not refused here: the owner may always ask, and the request is recorded and HELD (see
  // `platformHolds` and the block at the top of `executeStoreDeletion`). Refusing here would leave them no way to ask at all.
  const flight = await deps.moneyInFlight(store.id);
  if (flight && Object.values(flight).reduce((n, v) => n + v, 0) > 0) {
    reasons.push({
      code: 'STORE_HAS_MONEY_IN_FLIGHT',
      message: REASON_MESSAGES.STORE_HAS_MONEY_IN_FLIGHT,
      details: flight,
    });
  }
  if (await deps.hasBilledSubscription(store.id)) {
    // the day is a courtesy: a failed read still gives the reason
    const until = (await deps.billedUntil?.(store.id).catch(() => null)) ?? null;
    reasons.push({
      code: 'STORE_HAS_BILLED_SUBSCRIPTION',
      message: until
        ? `اشتراك المتجر لسه شغال. انت لغيته ومدته بتخلص يوم ${dayAr(until)}؛ جرّب تاني بعد اليوم ده.`
        : REASON_MESSAGES.STORE_HAS_BILLED_SUBSCRIPTION,
      ...(until ? { details: { paidUntil: until.toISOString() } } : {}),
    });
  }
  if (await deps.erasureBlocked(store.id)) {
    reasons.push({
      code: 'ERASURE_NOT_ENABLED',
      message: REASON_MESSAGES.ERASURE_NOT_ENABLED,
    });
  }
  if (await deps.isBillingParentWithSiblings(store)) {
    reasons.push({
      code: 'STORE_IS_BILLING_PARENT',
      message: REASON_MESSAGES.STORE_IS_BILLING_PARENT,
    });
  }
  return storeDeletionHeld()
    ? reasons.map(r => ({ ...r, message: `${r.message} ${STORE_DELETION_HOLD_NOTE.ar}` }))
    : reasons;
}

function tokenSubject(store: DeletionStore, userId: string) {
  return {
    tool: DELETION_TOOL,
    storeId: store.id,
    keyId: KEY_SLOT,
    userId,
    argsHash: hashConfirmArgs({ storeId: store.id, slug: store.slug }),
  };
}

type PreviewResult =
  | {
      ok: true;
      slug: string;
      storeName: string;
      coolingOffDays: number;
      confirmToken: string;
      /** We suspended the store: the request will be recorded and HELD for a super admin (Ruling ACCOUNT-CLOSE-2). */
      heldByPlatform: boolean;
      reasons: [];
    }
  | { ok: false; reasons: GuardReason[] };

export async function previewStoreDeletion(
  input: { storeId: string; userId: string },
  deps: DeletionDeps
): Promise<PreviewResult> {
  const store = await assertStoreOwner(deps, input.storeId, input.userId);
  const reasons = await evaluateGuards(deps, store);
  if (reasons.length > 0) return { ok: false, reasons };
  return {
    ok: true,
    slug: store.slug,
    storeName: store.name,
    coolingOffDays: COOLING_OFF_MS / 86_400_000,
    confirmToken: signConfirmToken(tokenSubject(store, input.userId)),
    heldByPlatform: platformHolds(store, null),
    reasons: [],
  };
}

export async function scheduleStoreDeletion(
  input: {
    storeId: string;
    userId: string;
    confirmToken: string;
    typedSlug: string;
    ownerEmail?: string;
  },
  deps: DeletionDeps
): Promise<DeletionRequest> {
  const store = await assertStoreOwner(deps, input.storeId, input.userId);
  if (store.deletionRequest?.state === 'pending') {
    throw new AppError(
      409,
      'DELETION_ALREADY_SCHEDULED',
      'A deletion is already scheduled for this store'
    );
  }
  // Typed slug first: a typo must not burn the single-use token.
  if (input.typedSlug !== store.slug) {
    throw new AppError(400, 'SLUG_MISMATCH', 'The typed store address does not match');
  }
  if (!verifyConfirmToken(input.confirmToken, tokenSubject(store, input.userId))) {
    throw new AppError(
      400,
      'CONFIRM_TOKEN_INVALID',
      'The confirmation expired or is invalid. Review and confirm again.'
    );
  }
  const reasons = await evaluateGuards(deps, store);
  if (reasons.length > 0) {
    throw new AppError(409, reasons[0].code, reasons[0].message, { reasons } as never);
  }
  // Single use: a replay (or a second tab) is refused. Fails closed when the claim store is down.
  if (!(await consumeConfirmToken(input.confirmToken))) {
    throw new AppError(
      400,
      'CONFIRM_TOKEN_INVALID',
      'The confirmation expired or is invalid. Review and confirm again.'
    );
  }
  const now = deps.now();
  // Read before the token is spent: a read that fails must not cost the owner their confirmation.
  const legalHold = storeDeletionHeld();
  const held = !legalHold && platformHolds(store, null);
  const request: DeletionRequest = {
    id: randomUUID(),
    requestedBy: input.userId,
    requestedAt: new Date(now).toISOString(),
    executeAfter: new Date(now + COOLING_OFF_MS).toISOString(),
    state: 'pending',
    // The legal hold wins: a store that is both ours and under a legal stop is held as legal, so the release route cannot lift it.
    ...(legalHold ? { heldAt: new Date(now).toISOString(), holdReason: 'legal' as const } : {}),
    ...(held ? { holdReason: 'platform' as const } : {}),
  };
  // EMIT FIRST, then save: if the send throws nothing is saved, so the owner's retry is not met with a 409 for a request that has
  // no job. If the save throws after a successful send, the job wakes up, finds no request with that id ('stale') and ends: the
  // request id is random, so a retry's own event is independent (idempotent by id, never a double execution).
  await deps.emit('store/deletion.scheduled', {
    storeId: store.id,
    requestId: request.id,
    executeAfter: request.executeAfter,
  });
  await deps.saveRequest(store.id, request);
  await deps.audit({
    action: 'STORE_DELETION_SCHEDULED',
    userId: input.userId,
    storeId: store.id,
    details: {
      requestId: request.id,
      executeAfter: request.executeAfter,
      slug: store.slug,
      ...(request.holdReason ? { held: request.holdReason } : {}),
    },
  });
  await deps.notifyOwner(held ? 'held' : 'scheduled', {
    to: input.ownerEmail ?? null,
    storeName: store.name,
    slug: store.slug,
    executeAfter: request.executeAfter,
  });
  return request;
}

export async function cancelStoreDeletion(
  input: { storeId: string; userId: string; role?: string; ownerEmail?: string },
  deps: DeletionDeps
): Promise<DeletionRequest> {
  // Super-admin override: the platform may cancel a pending deletion (support, a mistaken request); audited with the role.
  const store = await assertStoreOwner(deps, input.storeId, input.userId, { role: input.role });
  const current = store.deletionRequest;
  if (current?.state === 'executing') {
    throw new AppError(
      409,
      'DELETION_IN_PROGRESS',
      'The deletion is already running and can no longer be cancelled'
    );
  }
  if (!current || current.state !== 'pending') {
    throw new AppError(409, 'NO_PENDING_DELETION', 'There is no scheduled deletion to cancel');
  }
  const cancelled: DeletionRequest = {
    ...current,
    state: 'cancelled',
    cancelledAt: new Date(deps.now()).toISOString(),
    cancelledBy: input.userId,
  };
  // Compare-and-set: if the executor claimed the request between our read and this write, the cancel loses and says so.
  if (!(await deps.transition(store.id, { id: current.id, state: 'pending' }, cancelled))) {
    throw new AppError(
      409,
      'DELETION_IN_PROGRESS',
      'The deletion is already running and can no longer be cancelled'
    );
  }
  await deps.audit({
    action: 'STORE_DELETION_CANCELLED',
    userId: input.userId,
    storeId: store.id,
    details: {
      requestId: current.id,
      byRole: input.role === 'super_admin' ? 'super_admin' : 'owner',
    },
  });
  await deps.notifyOwner('cancelled', {
    to: input.ownerEmail ?? null,
    storeName: store.name,
    slug: store.slug,
  });
  return cancelled;
}

export async function readDeletionStatus(
  input: { storeId: string; userId: string; role?: string },
  deps: DeletionDeps
): Promise<{
  request: DeletionRequest | null;
  isOwner: boolean;
  /** True only for a super admin looking at a pending deletion WE suspended: the one viewer who may release it. */
  canRelease: boolean;
}> {
  // Super-admin override: may read an owner's pending deletion (support). `isOwner` tells the UI which controls to show.
  const store = await assertStoreOwner(deps, input.storeId, input.userId, { role: input.role });
  const req = store.deletionRequest;
  const canRelease =
    input.role === 'super_admin' &&
    req?.state === 'pending' &&
    platformHolds(store, req) &&
    !storeDeletionHeld();
  return {
    request: store.deletionRequest,
    isOwner: !!store.ownerId && store.ownerId === input.userId,
    canRelease,
  };
}

type ExecuteOutcome =
  | { outcome: 'executed' }
  | { outcome: 'not-due' | 'cancelled' | 'stale' | 'gone' | 'done' | 'voided' }
  | { outcome: 'blocked'; reasons: GuardReason[] };

/**
 * Refusals `StoreService.delete` raises that BLOCK (request back to pending, re-checked daily) instead of failing the job:
 * code -> HTTP status. FISCAL_ARCHIVE_FAILED (503) means the 6-year fiscal archive could not be written: nothing was deleted.
 */
const BLOCKING_DELETE_CODES = new Map<string, number>([
  ['STORE_HAS_MONEY_IN_FLIGHT', 409],
  ['STORE_IS_BILLING_PARENT', 409],
  ['FISCAL_ARCHIVE_FAILED', 503],
]);

/**
 * The store is one WE suspended and this request has not been released: the deletion waits for a super admin (Ruling
 * ACCOUNT-CLOSE-2). Read from the STORE every time, never from what the request says: a suspension lifted while the request waits
 * lets it run on its own date, and a store suspended during the 14 days holds it, exactly as #1693's `heldByPlatform` read it.
 * A released request stays released, even if we suspend the store again afterwards.
 */
function platformHolds(
  store: { heldByPlatform: boolean },
  request: { releasedAt?: string } | null | undefined
): boolean {
  return store.heldByPlatform && !request?.releasedAt;
}

const heldReason = (): GuardReason => ({
  code: 'STORE_DELETION_ON_HOLD',
  message: REASON_MESSAGES.STORE_DELETION_ON_HOLD,
});

const platformHeldReason = (): GuardReason => ({
  code: 'STORE_SUSPENDED_BY_PLATFORM',
  message: REASON_MESSAGES.STORE_SUSPENDED_BY_PLATFORM,
});

/**
 * A super admin lets the deletion of a platform-suspended store go ahead (Ruling ACCOUNT-CLOSE-2). The released request gets a NEW
 * id and its own job: the first job may have given up long ago, and if it is still waiting it finds a stale id and ends, so the
 * deletion has exactly one job. The owner's 14 days are kept: it runs on the date they were given, or now when that has passed.
 *
 * A LEGAL hold is not releasable here (LEGAL-STOP-1223): that is the operator's decision, not a deletion release.
 */
export async function releaseHeldDeletion(
  input: { storeId: string; userId: string; role?: string },
  deps: DeletionDeps
): Promise<DeletionRequest> {
  if (input.role !== 'super_admin')
    throw new AppError(403, 'FORBIDDEN', 'Only a super admin can release a held deletion');
  const store = await assertStoreOwner(deps, input.storeId, input.userId, { role: input.role });
  const current = store.deletionRequest;
  if (current?.state !== 'pending')
    throw new AppError(409, 'NO_PENDING_DELETION', 'There is no scheduled deletion to release');
  if (
    storeDeletionHeld() ||
    current.holdReason === 'legal' ||
    (!!current.heldAt && current.holdReason !== 'platform')
  )
    throw new AppError(
      409,
      'DELETION_ON_LEGAL_HOLD',
      'مسح المتاجر متوقف على المنصة لمراجعة قانونية، فالطلب ده مش بيتحل من هنا. / Shop deletion is on hold for a legal matter: this request cannot be released here.'
    );
  if (!platformHolds(store, current))
    throw new AppError(409, 'DELETION_NOT_HELD', 'This deletion is not waiting for a release');
  const nowIso = new Date(deps.now()).toISOString();
  const released: DeletionRequest = {
    id: randomUUID(),
    requestedBy: current.requestedBy,
    requestedAt: current.requestedAt,
    // An unreadable date stays as it is, so the run still refuses it (fail closed).
    executeAfter: Date.parse(current.executeAfter) <= deps.now() ? nowIso : current.executeAfter,
    state: 'pending',
    releasedAt: nowIso,
    releasedBy: input.userId,
  };
  // Emit first, as when scheduling: a job without its request ends as stale, a request without a job would never run.
  await deps.emit('store/deletion.scheduled', {
    storeId: store.id,
    requestId: released.id,
    executeAfter: released.executeAfter,
  });
  if (!(await deps.transition(store.id, { id: current.id, state: 'pending' }, released)))
    throw new AppError(409, 'NO_PENDING_DELETION', 'The request changed meanwhile. Reload it.');
  await deps.audit({
    action: 'STORE_DELETION_RELEASED',
    userId: input.userId,
    storeId: store.id,
    details: { requestId: current.id, releasedRequestId: released.id },
  });
  await deps
    .notifyOwner('scheduled', {
      to: null,
      storeName: store.name,
      slug: store.slug,
      executeAfter: released.executeAfter,
    })
    .catch(() => undefined);
  return released;
}

export async function executeStoreDeletion(
  input: { storeId: string; requestId: string },
  deps: DeletionDeps
): Promise<ExecuteOutcome> {
  // The durable marker decides first. A store that was DELETED (its directory row retired or gone; a Durable-Object store's own record may
  // still read as a closed shell) under THIS request: a sealed marker is the only "done"; a pending one means the delete committed but
  // the erasure may not have finished (the process died, or a step failed and the job retried): RESUME it (idempotent steps; a failure
  // throws so the job retries again), and only then seal the marker, audit and tell the owner.
  const marker = await deps.erasure.read(input.storeId);
  if (marker && marker.requestId === input.requestId) {
    if (marker.state === 'complete') {
      await finishTail(deps, marker, marker.at); // a run that stopped after the seal left the record or the notice undone
      return { outcome: 'done' };
    }
    if (await deps.erasure.deleteCommitted(input.storeId)) {
      // LEGAL-STOP-1223: a delete that already committed erases nothing more; the marker stays open for a later run
      if (storeDeletionHeld()) {
        logger.warn({ storeId: input.storeId }, '[STORE] erasure not resumed: deletion is on hold');
        await deps.audit({
          action: 'STORE_DELETION_BLOCKED',
          userId: marker.requestedBy,
          storeId: input.storeId,
          storeGone: true,
          details: { requestId: marker.requestId, reasons: ['STORE_DELETION_ON_HOLD'] },
        });
        return { outcome: 'blocked', reasons: [heldReason()] };
      }
      await deps.erasure.resume(marker);
      await finishExecution(deps, marker);
      return { outcome: 'executed' };
    }
    // marker pending but the store still stands (the delete was refused before it committed): carry on, the marker is rewritten below
  }
  const store = await deps.loadStore(input.storeId);
  if (!store) return { outcome: 'gone' };
  const req = store.deletionRequest;
  if (!req || req.id !== input.requestId) return { outcome: 'stale' };
  if (req.state === 'cancelled') return { outcome: 'cancelled' };
  if (req.state === 'executed') return { outcome: 'done' };
  // FAIL CLOSED on an unreadable date: `NaN` makes a plain `<` false, so an irreversible delete could run before its cooling-off
  // window. Only a readable date that has passed lets the delete run; an unreadable one holds the job here indefinitely, and the
  // request stays pending and visible rather than deleting a store on a date nobody can read.
  const dueAt = Date.parse(req.executeAfter);
  if (!(deps.now() >= dueAt)) return { outcome: 'not-due' };
  const nowIso = () => new Date(deps.now()).toISOString();
  // The requester must still own the store: a transfer during the 14 days means the new owner never asked for this.
  if (store.ownerId !== req.requestedBy) {
    const voided: DeletionRequest = {
      ...req,
      state: 'cancelled',
      cancelledAt: nowIso(),
      cancelledBy: 'system',
      voidedReason: 'owner_changed',
    };
    if (await deps.transition(store.id, { id: req.id, state: req.state }, voided)) {
      await deps.audit({
        action: 'STORE_DELETION_VOIDED_OWNER_CHANGED',
        userId: req.requestedBy,
        storeId: store.id,
        details: { requestId: req.id, newOwnerId: store.ownerId },
      });
      // No address is stored on the request: the requester's current address is read now. The audit row is the record either way.
      await deps
        .notifyOwner('voided', {
          to: await deps.ownerEmail(req.requestedBy).catch(() => null),
          storeName: store.name,
          slug: store.slug,
        })
        .catch(() => undefined);
    }
    return { outcome: 'voided' };
  }
  const block = async (
    reasons: GuardReason[],
    from: DeletionState,
    keep: Partial<DeletionRequest> = {}
  ): Promise<ExecuteOutcome> => {
    // Visible state (the owner and super admin read `lastBlock`), an audit row per attempt, back to pending for the daily re-check.
    await deps.transition(
      store.id,
      { id: req.id, state: from },
      {
        ...req,
        ...keep,
        state: 'pending',
        lastBlock: { code: reasons[0].code, at: nowIso() },
      }
    );
    await deps.audit({
      action: 'STORE_DELETION_BLOCKED',
      userId: req.requestedBy,
      storeId: store.id,
      details: { requestId: req.id, reasons: reasons.map(r => r.code) },
    });
    return { outcome: 'blocked', reasons };
  };
  // LEGAL-STOP-1223: before the guards, the claim and the marker, so a waiting request stays `pending` and can be cancelled.
  // A platform hold (Ruling ACCOUNT-CLOSE-2) blocks the same way until a super admin releases it; a released request runs.
  const legalHold =
    storeDeletionHeld() ||
    req.holdReason === 'legal' ||
    (!!req.heldAt && req.holdReason !== 'platform');
  const platformHold = platformHolds(store, req);
  if (legalHold || platformHold) {
    logger.warn(
      { storeId: store.id, hold: legalHold ? 'legal' : 'platform' },
      '[STORE] owner deletion not run: deletion is on hold'
    );
    return block(
      [legalHold ? heldReason() : platformHeldReason()],
      req.state,
      legalHold ? { heldAt: req.heldAt ?? nowIso() } : {}
    );
  }
  // The window is 14 days: money or billing may have changed since the schedule. Re-check, never delete blind.
  const reasons = await evaluateGuards(deps, store);
  if (reasons.length > 0) return block(reasons, req.state);
  // Claim: pending -> executing is a compare-and-set, so a cancel that landed first wins and a cancel after it is refused.
  // `executing` already (a crashed earlier attempt) resumes: the delete is idempotent and converges.
  if (req.state === 'pending') {
    if (
      !(await deps.transition(
        store.id,
        { id: req.id, state: 'pending' },
        { ...req, state: 'executing' }
      ))
    ) {
      return { outcome: 'cancelled' };
    }
  }
  // The marker BEFORE the delete: the store row (and with it this request) is gone once the delete commits.
  const pendingMarker: ErasureMarker = {
    storeId: store.id,
    requestId: req.id,
    requestedBy: req.requestedBy,
    storeName: store.name,
    slug: store.slug,
    wasOnDo: false, // set by `begin` (it knows where the store lives); the resume reads it back
    state: 'pending',
    at: nowIso(),
  };
  await deps.erasure.begin({
    storeId: store.id,
    requestId: req.id,
    requestedBy: req.requestedBy,
    storeName: store.name,
    slug: store.slug,
  });
  try {
    await deps.deleteStore(store.id, req.requestedBy, req.id);
  } catch (err) {
    // A Durable Object store checks its money inside the delete (it cannot be read before): that 409 is a BLOCK, not a failure.
    if (err instanceof AppError && BLOCKING_DELETE_CODES.get(err.code) === err.statusCode) {
      return block(
        [
          {
            code: err.code as GuardReason['code'],
            message: err.message,
            details: err.details as never,
          },
        ],
        'executing'
      );
    }
    throw err; // the job retries; the request stays `executing` and resumes
  }
  // `deleteStore` returned: the delete committed AND every erasure step succeeded (a failed step throws and never reaches here).
  await finishExecution(deps, pendingMarker);
  return { outcome: 'executed' };
}

/**
 * The deletion is DONE only here, after the delete AND every erasure step succeeded: seal the marker, write the audit row and tell the
 * owner. Also the tail of a RESUMED run (the process died after the delete committed). The store row (and its settings) is gone, so
 * nothing is left to mark on the request; the notice is best effort (a mail failure must not fail and retry a finished job).
 */
async function finishExecution(deps: DeletionDeps, marker: ErasureMarker): Promise<void> {
  const sealed: ErasureMarker = { ...marker, tail: { recorded: false, told: false } };
  await deps.erasure.complete(sealed);
  await finishTail(deps, sealed);
}

/**
 * The two steps after the seal, each done once: the audit row (its id is fixed by the request, so a repeat lands on the same row) and
 * the owner's notice. Each is noted on the marker when done, and a repeat does only what is missing. The provider has no duplicate
 * check, so a stop between a sent mail and its note is the one case that can send it twice.
 * A marker sealed before the notes existed: the record came before the notice, so a missing record means neither was done; with the
 * record there nobody can tell whether the notice went out, and it is not sent again. One sealed longer ago than the audit log is
 * kept is left alone: its record may be archived, which looks the same as missing.
 */
const AUDIT_KEPT_MS = 90 * 86_400_000;
async function finishTail(
  deps: DeletionDeps,
  marker: ErasureMarker,
  sealedAt?: string
): Promise<void> {
  let tail = marker.tail;
  if (!tail) {
    // an unreadable date counts as old: nothing is written or sent on a guess
    if (!(deps.now() - Date.parse(marker.at) < AUDIT_KEPT_MS)) return;
    if (await deps.erasure.hasRecord(marker)) return;
    // noted BEFORE the record is written: a stop right after it would otherwise look like "record there, notice unknown"
    tail = { recorded: false, told: false };
    await deps.erasure.noteTail(marker, tail);
  }
  if (!tail.recorded) {
    await deps.audit({
      action: 'STORE_DELETED_BY_OWNER',
      userId: marker.requestedBy,
      storeId: marker.storeId,
      storeGone: true,
      details: { requestId: marker.requestId, slug: marker.slug, storeName: marker.storeName },
      once: { key: marker.requestId, at: sealedAt },
    });
    tail = { ...tail, recorded: true };
    await deps.erasure.noteTail(marker, tail);
  }
  if (tail.told) return;
  try {
    await deps.notifyOwner('executed', {
      to: await deps.ownerEmail(marker.requestedBy),
      storeName: marker.storeName,
      slug: marker.slug,
    });
    await deps.erasure.noteTail(marker, { ...tail, told: true });
  } catch {
    // Best effort, on purpose: the deletion is done and the job ends, so nothing repeats a failed notice by itself. The marker keeps it
    // as missing, and any later run of the same request sends it.
  }
}

/** Failed executions that are retried automatically, one day apart; the next failure needs a person. */
export const MAX_EXECUTION_RECOVERIES = 5;
const RETRY_DELAY_MS = 86_400_000;
export interface RecoveryResult {
  /** The request (or the committed delete's erasure marker) was found stuck and handled. */
  recovered: boolean;
  /** A fresh execute event was queued for now + 1 day, so "we retry automatically" is true. */
  retryScheduled: boolean;
  /** The automatic retries are spent: a person has to act (the caller says so in the P1 alert). */
  exhausted: boolean;
  attempt?: number;
  /**
   * Nothing is stuck: the request was cancelled, finished or replaced, or another run already recovered it (the caller logs it, no page).
   * False with `recovered` false means a state recovery cannot explain (a person has to look).
   */
  settled?: boolean;
}

/** The retry event's id: a second delivery of the same failure (a re-run failure handler, two racing runs) queues nothing new. */
function recoveryEventId(requestId: string, attempt: number): string {
  return `${requestId}:recovery:${attempt}`;
}

/**
 * The job died for good (retries spent). Two stuck states, and in both nothing else ever starts the job again:
 *  - the request is still `executing` or `pending` (the delete did not commit): (re)write it as `pending` (compare-and-set, so a request
 *    that moved on is left alone) with the failure on `lastBlock`, so the owner can cancel;
 *  - the store is gone but its erasure marker for THIS request is still `pending` (the delete committed, an erasure step kept failing):
 *    the execute path resumes from the marker.
 * Either way the next attempt is queued for tomorrow, up to MAX_EXECUTION_RECOVERIES, and the retry event's id is fixed per attempt
 * (recoveryEventId), so the same failure delivered twice queues one retry. The retry is emitted BEFORE the request moves (as request
 * creation does): a transition lost to a cancel or a parallel recovery leaves a queued run that finds nothing pending and ends.
 * The count travels on the request and on the event (`recovery`). A gone store has no request left, so there it is counted per event
 * chain: an event sent without `recovery` (none is today) would start a new count; the chain still ends when the erasure succeeds.
 * Spent retries leave the request pending with lastBlock EXECUTION_EXHAUSTED (the owner's card says support has it; the owner can still
 * cancel). The caller raises the P1 alert with the result.
 */
export async function recoverFailedExecution(
  input: { storeId: string; requestId: string; reason: string; recovery?: number },
  deps: DeletionDeps
): Promise<RecoveryResult> {
  const none: RecoveryResult = { recovered: false, retryScheduled: false, exhausted: false };
  const settled: RecoveryResult = { ...none, settled: true };
  const reason = input.reason.slice(0, 300);
  /** True when the retry for `attempt` is queued (or already was: same id). */
  const emitRetry = async (attempt: number): Promise<boolean> => {
    try {
      await deps.emit(
        'store/deletion.scheduled',
        {
          storeId: input.storeId,
          requestId: input.requestId,
          executeAfter: new Date(deps.now() + RETRY_DELAY_MS).toISOString(),
          recovery: attempt,
        },
        { id: recoveryEventId(input.requestId, attempt) }
      );
      return true;
    } catch {
      return false;
    }
  };
  // The marker decides first, as in `executeStoreDeletion`: a deleted Durable-Object store may still read as a closed shell, and a
  // sealed deletion must never be written back to `pending`. Only what is missing after the seal is finished.
  const marker = await deps.erasure.read(input.storeId);
  if (marker?.requestId === input.requestId && marker.state === 'complete') {
    await finishTail(deps, marker, marker.at);
    return settled;
  }
  const store = await deps.loadStore(input.storeId);
  if (!store) {
    // no marker for this request: deleted another way
    if (!marker || marker.requestId !== input.requestId || marker.state !== 'pending')
      return settled;
    if (!(await deps.erasure.deleteCommitted(input.storeId))) return none;
    const attempt = (input.recovery ?? 0) + 1;
    const exhausted = attempt > MAX_EXECUTION_RECOVERIES;
    const retryScheduled = !exhausted && (await emitRetry(attempt));
    await deps.audit({
      action: exhausted ? 'STORE_ERASURE_RETRIES_EXHAUSTED' : 'STORE_ERASURE_RETRY_QUEUED',
      userId: marker.requestedBy,
      storeId: input.storeId,
      storeGone: true,
      details: { requestId: input.requestId, reason, attempt, retryScheduled },
    });
    return { recovered: true, retryScheduled, exhausted, attempt };
  }
  const req = store.deletionRequest;
  // `pending` too: a run that died before it claimed the request (a guard read threw, the cooling-off wait failed) leaves a pending
  // request with no job behind it, just as stuck as an `executing` one.
  if (!req || req.id !== input.requestId || (req.state !== 'executing' && req.state !== 'pending'))
    return settled;
  // A later attempt already owns this request (this failure was recovered before, or the queued retry is the one running now).
  if ((req.recoveries ?? 0) > (input.recovery ?? 0)) return settled;
  const attempt = Math.max(req.recoveries ?? 0, input.recovery ?? 0) + 1;
  const exhausted = attempt > MAX_EXECUTION_RECOVERIES;
  const retryScheduled = !exhausted && (await emitRetry(attempt));
  const ok = await deps.transition(
    store.id,
    { id: req.id, state: req.state },
    {
      ...req,
      state: 'pending',
      recoveries: attempt,
      lastBlock: {
        code: exhausted ? 'EXECUTION_EXHAUSTED' : 'EXECUTION_FAILED',
        at: new Date(deps.now()).toISOString(),
        reason,
      },
    }
  );
  if (!ok) return settled; // a cancel or a parallel recovery moved it first (the same retry id was sent, so nothing new is queued)
  await deps.audit({
    action: exhausted ? 'STORE_DELETION_RETRIES_EXHAUSTED' : 'STORE_DELETION_EXECUTION_FAILED',
    userId: req.requestedBy,
    storeId: store.id,
    details: { requestId: req.id, reason, attempt, retryScheduled },
  });
  return { recovered: true, retryScheduled, exhausted, attempt };
}

/** Step-up for the whole-store export (M2): a single-use token bound to (store, owner), issued to the owner only. */
function exportSubject(storeId: string, userId: string) {
  return {
    tool: EXPORT_TOOL,
    storeId,
    keyId: KEY_SLOT,
    userId,
    argsHash: hashConfirmArgs({ storeId }),
  };
}
export async function issueStoreExportToken(
  input: { storeId: string; userId: string },
  deps: DeletionDeps
): Promise<{ confirmToken: string }> {
  const store = await assertStoreOwner(deps, input.storeId, input.userId);
  return { confirmToken: signConfirmToken(exportSubject(store.id, input.userId)) };
}
/** Verifies (does not consume) an export token; `consumeExportToken` spends it once the bundle is ready. */
export function verifyStoreExportToken(input: {
  storeId: string;
  userId: string;
  confirmToken: string;
}): boolean {
  return verifyConfirmToken(input.confirmToken, exportSubject(input.storeId, input.userId));
}
export const consumeStoreExportToken = consumeConfirmToken;
