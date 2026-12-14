/**
 * Provider activation on request (ruling PROVIDERS-ACTIVATION).
 *
 * A merchant saves their OWN credentials for a payment gateway / shipping carrier the catalog does
 * not list as verified, runs Test connection, and asks Ebda to activate it. Ebda re-runs the test
 * with the stored credentials, fixes whatever is wrong, and activates the provider for THAT store.
 * `status = 'activated'` is the per-store override every enable gate accepts (catalog-verified OR
 * store-activated, see `provider-gate.ts`); only the super-admin functions below write it.
 *
 * The credentials never leave the server: every result here is a status, a code and a time.
 *
 * SELF-SERVICE (gap A7, task 12): since PROVIDERS-3 nothing REQUIRES a super admin any more (the enable gate is a
 * passing test of the stored credentials). The merchant's own "Test and turn on" is the activation:
 * `previewSelfActivation` runs the check on the SERVER (the result can never come from a request body), and only a
 * pass mints a single-use confirm token bound to a hash of {provider, mode, that exact test run};
 * `confirmSelfActivation` verifies + consumes it, re-checks the gate, enables the provider for checkout, appends a
 * ledger row and pages ops (P1). The super admin keeps `activate` (the dormant request queue) and `deactivate`.
 */
import { isDemoStore } from '../lib/demo-store';
import { isP2002 } from '../lib/prisma-errors';
import { withSavepoint } from '../lib/savepoint';
import { claimRequestedActivation } from './provider-claims';
import { storeDb, storeWriter } from '../lib/repo-factory';
import { onD1 } from './platform/billing-d1';
import {
  acrossStoresFlat,
  prisma,
  Prisma,
  runInStoreScope,
  storeDirectory,
  withStore,
} from '@ebda/database';
import { storeRepo } from '../lib/repo-factory';
import { asOperator, platformHubOnD1 } from '../lib/platform-scope';
import { listDirectoryStores } from './platform/directory-d1';
import { gateRead } from './platform/access-d1';
import { getAccountsBrief } from '../lib/identity-client';
import {
  BRAND,
  getProviderEntry,
  isActivationRequestable,
  describeConnectionCheck,
  type ConnectionCheckView,
} from '@ebda/shared';
import { AppError } from '../middleware/error-handler';
import { auditLog } from '../middleware/security';
import logger from '../lib/logger';
import { sendAlert } from './alerts.service';
import { AIService } from './ai.service';
import { isProviderVerified, reportConnectionCheck } from './provider-verification.service';
import {
  confirmTokenId,
  consumeConfirmToken,
  hashConfirmArgs,
  signConfirmToken,
  verifyConfirmToken,
  CONFIRM_TOKEN_TTL_MS,
} from '../mcp/merchant-confirm-token';
import { withIdempotencyKey } from '../lib/money-idempotency';
import { emailQueue } from './email-queue.service';
import { PaymentService } from './payment.service';
import { shippingCarrierService } from './shipping-carrier.service';
import {
  assertCarrierEnableAllowed,
  carrierTestIsCurrent,
  carrierTestLooksCurrent,
  type ConnectableCarrierRow,
} from './carriers/carrier-connection.service';
import {
  assertEnableAllowed,
  connectionTestIsCurrent,
  connectionTestLooksCurrent,
  runConnectionTest,
  type ConnectableRow,
} from './payment-providers/provider-connection.service';

export const ACTIVATION_STATUSES = ['requested', 'activated', 'rejected'] as const;
export type ActivationStatus = (typeof ACTIVATION_STATUSES)[number];

export interface ActivationActor {
  userId: string;
  ip?: string;
  userAgent?: string;
}

/** What a merchant sees of their own request. */
export interface PublicActivationRequest {
  id: string;
  provider: string;
  status: ActivationStatus;
  note: string | null;
  requestedAt: string;
  decidedAt: string | null;
}

export interface LastTest {
  ok: boolean;
  code: string;
  mode: string;
  at: string;
  /** The test covers exactly the credentials stored now (an edit since then makes it stale). */
  current: boolean;
}

export interface AdminActivationRequest extends PublicActivationRequest {
  storeId: string;
  storeName: string;
  storeSlug: string;
  kind: 'payments' | 'shipping';
  lastTest: LastTest | null;
  /** An admin turned this provider off for the store and has not lifted it: the screen offers Unblock, not Activate. */
  blocked: boolean;
  /** The provider is switched ON for checkout right now (read from the store's own row), whatever the request or block says. */
  providerOn: boolean;
}

type RequestRow = Prisma.ProviderActivationRequestGetPayload<object>;

function toPublic(r: RequestRow): PublicActivationRequest {
  return {
    id: r.id,
    provider: r.provider,
    status: r.status as ActivationStatus,
    note: r.note,
    requestedAt: r.requestedAt.toISOString(),
    decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
  };
}

// One site per operation on the request table (the prisma-sites ratchet, tests/unit/no-prisma-in-routes.test.ts).
/** The store's live (requested | activated) request for a provider, or null. */
function findOpenRequest(storeId: string, provider: string): Promise<RequestRow | null> {
  return prisma.providerActivationRequest.findFirst({
    where: { storeId, provider, status: { in: ['requested', 'activated'] } },
  });
}
function createRequest(
  storeId: string,
  data: Omit<Prisma.ProviderActivationRequestUncheckedCreateInput, 'storeId'>
): Promise<RequestRow> {
  return prisma.providerActivationRequest.create({ data: { storeId, ...data } });
}
function decideRequest(
  id: string,
  storeId: string,
  data: Prisma.ProviderActivationRequestUncheckedUpdateInput
): Promise<RequestRow> {
  return prisma.providerActivationRequest.update({ where: { id, storeId }, data });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** A catalog provider that can be activated on request, or the error the route returns. */
function requestableEntry(provider: string) {
  const entry = getProviderEntry(provider);
  if (!entry) throw new AppError(404, 'UNKNOWN_PROVIDER', `Unknown provider "${provider}"`);
  if (entry.manual) {
    throw new AppError(422, 'NO_CREDENTIALS', `${provider} needs no activation`);
  }
  if (!isActivationRequestable(entry)) {
    throw new AppError(409, 'ALREADY_AVAILABLE', `${provider} is already available to every store`);
  }
  return entry;
}

/** The stored connection row (credentials ciphertext included) of a store's provider, or null. */
async function loadConnection(storeId: string, provider: string, kind: 'payments' | 'shipping') {
  // the store's own backend (NEON-ZERO, Ruling NZ-C-8): its Durable Object for a DO store, `prisma` otherwise
  const db = await storeDb(storeId);
  if (kind === 'payments') {
    const row = await (
      await storeDb(storeId)
    ).paymentConfig.findFirst({ where: { provider, storeId } });
    if (!row) return null;
    return { kind, row, test: row.connectionTest };
  }
  const row = await db.shippingCarrierConfig.findUnique({
    where: { storeId_carrier: { storeId, carrier: provider } },
  });
  if (!row) return null;
  return { kind, row, test: row.connectionTest };
}

function lastTestOf(
  conn: NonNullable<Awaited<ReturnType<typeof loadConnection>>>
): LastTest | null {
  const t = conn.test;
  if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
  const s = t as { ok?: boolean; code?: string; mode?: string; at?: string };
  if (typeof s.ok !== 'boolean' || !s.at) return null;
  const current =
    conn.kind === 'payments'
      ? connectionTestLooksCurrent(conn.row as unknown as ConnectableRow)
      : carrierTestLooksCurrent(conn.row as unknown as ConnectableCarrierRow);
  return {
    ok: s.ok,
    code: String(s.code ?? 'unknown'),
    mode: String(s.mode ?? ''),
    at: s.at,
    current,
  };
}

// ---------------------------------------------------------------------------
// Merchant side
// ---------------------------------------------------------------------------

/** This store's requests, newest first, one (the latest) per provider. */
export async function listStoreRequests(storeId: string): Promise<PublicActivationRequest[]> {
  const rows = await prisma.providerActivationRequest.findMany({
    where: { storeId },
    orderBy: { requestedAt: 'desc' },
  });
  const seen = new Set<string>();
  const latest: PublicActivationRequest[] = [];
  for (const r of rows) {
    if (seen.has(r.provider)) continue;
    seen.add(r.provider);
    latest.push(toPublic(r));
  }
  return latest;
}

/**
 * Record the request (idempotent while one is open). Runs inside the caller's tenant scope. The
 * notifications are sent by `notifyOpsOfRequest` AFTER the caller's transaction committed.
 */
export async function requestActivation(
  storeId: string,
  provider: string,
  actor: ActivationActor
): Promise<{ request: PublicActivationRequest; created: boolean }> {
  const entry = requestableEntry(provider);
  const conn = await loadConnection(storeId, provider, entry.kind);
  if (!conn || !(conn.row as { credentials?: string | null }).credentials) {
    throw new AppError(
      422,
      'CREDENTIALS_REQUIRED',
      'Save your credentials for this provider before requesting activation'
    );
  }
  const open = await findOpenRequest(storeId, provider);
  if (open) {
    if (open.status === 'activated') {
      throw new AppError(
        409,
        'ALREADY_ACTIVATED',
        `${provider} is already activated for this store`
      );
    }
    return { request: toPublic(open), created: false };
  }
  const row = await createRequest(storeId, {
    provider,
    status: 'requested',
    requestedById: actor.userId,
  });
  await auditLog({
    action: 'provider_activation.requested',
    storeId,
    userId: actor.userId,
    resourceType: 'provider_activation_request',
    resourceId: row.id,
    details: { storeId, provider, kind: entry.kind },
    ip: actor.ip,
    userAgent: actor.userAgent,
  });
  return { request: toPublic(row), created: true };
}

/**
 * Tell Ebda a request arrived: email to the support address through the existing email queue,
 * plus the Telegram ops alert. Best effort by design: the request row is the record (it shows in
 * the super-admin list), so a failed notification is logged and alerted, never a failed request.
 */
export async function notifyOpsOfRequest(args: {
  storeId: string;
  storeName: string;
  provider: string;
  requestedAt: string;
  requesterEmail?: string;
}): Promise<{ emailQueued: boolean }> {
  const { storeId, storeName, provider, requestedAt, requesterEmail } = args;
  const entry = getProviderEntry(provider);
  const label = entry?.name.en ?? provider;
  const subject = `Activation request: ${label} for ${storeName}`;
  const lines = [
    `Store: ${storeName} (${storeId})`,
    `Provider: ${label} (${provider}, ${entry?.kind ?? 'unknown'})`,
    `Requested at: ${requestedAt}`,
    requesterEmail ? `Requested by: ${requesterEmail}` : '',
    'Merchants can turn a provider on themselves once their own test passes; this request is optional. Open Activation requests in the super-admin area to run the test or activate.',
  ].filter(Boolean);
  let emailQueued = false;
  try {
    await emailQueue.enqueue(null, {
      to: BRAND.supportEmail,
      subject,
      text: lines.join('\n'),
      html: `<p>${lines.map(l => escapeHtml(l)).join('<br>')}</p>`,
      ...(requesterEmail ? { replyTo: requesterEmail } : {}),
    });
    emailQueued = true;
  } catch (err) {
    logger.error({ err, storeId, provider }, '[ACTIVATION] could not queue the ops email');
  }
  void sendAlert({
    level: 'p1',
    scope: 'store',
    store: { id: storeId, name: storeName },
    source: 'provider-activation.requested',
    title: `Activation request: ${label}`,
    body: lines.join('\n'),
  }).catch(() => undefined);
  return { emailQueued };
}

// ---------------------------------------------------------------------------
// Super-admin side
// ---------------------------------------------------------------------------

/** Every store's requests (newest first), each with the store's last Test connection result. */
export async function listAllRequests(
  status?: ActivationStatus
): Promise<AdminActivationRequest[]> {
  const onD1 = await platformHubOnD1();
  const directory = onD1 ? await listDirectoryStores() : await storeDirectory();
  const stores = new Map(directory.map(s => [s.id, s]));
  const forStore = async (storeId: string) => {
    const found = await prisma.providerActivationRequest.findMany({
      where: { storeId, ...(status ? { status } : {}) },
    });
    const blockedAt = await blockedProviders(storeId);
    const where = {
      storeName: stores.get(storeId)?.name ?? storeId,
      storeSlug: stores.get(storeId)?.slug ?? '',
    };
    const out: AdminActivationRequest[] = [];
    for (const r of found) {
      const entry = getProviderEntry(r.provider);
      if (!entry) continue;
      const conn = await loadConnection(storeId, r.provider, entry.kind);
      out.push({
        ...toPublic(r),
        storeId,
        ...where,
        kind: entry.kind,
        lastTest: conn ? lastTestOf(conn) : null,
        blocked: blockedAt.has(r.provider),
        providerOn: conn ? rowEnabled(conn) : false,
      });
    }
    // A blocked provider with no request row of its own (a verified one never has one) still gets a line, so the block
    // can be lifted from the screen.
    if (!status || status === 'rejected') {
      for (const [provider, at] of blockedAt) {
        const entry = getProviderEntry(provider);
        if (!entry || entry.manual || found.some(r => r.provider === provider)) continue;
        const conn = await loadConnection(storeId, provider, entry.kind);
        out.push({
          id: `blocked:${provider}`,
          provider,
          status: 'rejected',
          note: null,
          requestedAt: at.toISOString(),
          decidedAt: at.toISOString(),
          storeId,
          ...where,
          kind: entry.kind,
          lastTest: conn ? lastTestOf(conn) : null,
          blocked: true,
          providerOn: conn ? rowEnabled(conn) : false,
        });
      }
    }
    return out;
  };
  // With the hub on D1 the requests are D1 rows and each store's connection is read from its own backend: no cross-store
  // Postgres transaction (the explicit id list also keeps `acrossStores` off the Postgres directory definer).
  let rows: AdminActivationRequest[] = [];
  if (onD1) {
    for (let i = 0; i < directory.length; i += 8) {
      const batch = directory.slice(i, i + 8);
      rows = rows.concat(
        (await Promise.all(batch.map(s => withStore(s.id, () => forStore(s.id))))).flat()
      );
    }
  } else rows = await acrossStoresFlat(forStore, { abortOnError: true });
  return rows.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
}

function clearProviderCaches(storeId: string): void {
  PaymentService.clearCache(storeId);
  void shippingCarrierService.invalidateCarrierConfigCache(storeId).catch(() => undefined);
}

/** Re-run Test connection with the store's stored credentials. Returns status only, never keys. */
export async function runTestForStore(
  storeId: string,
  provider: string,
  actor: ActivationActor
): Promise<LastTest> {
  const entry = getProviderEntry(provider);
  if (!entry || entry.manual)
    throw new AppError(404, 'UNKNOWN_PROVIDER', `Unknown provider "${provider}"`);
  if (entry.kind === 'payments') {
    const row = await (
      await storeDb(storeId)
    ).paymentConfig.findFirst({ where: { provider, storeId } });
    if (!row)
      throw new AppError(404, 'NOT_FOUND', 'The store has not saved credentials for this provider');
    // The gateway call holds no transaction: read, call, then a short write.
    const { result, stored } = await runConnectionTest(row);
    await withStore(storeId, async () =>
      (await storeWriter(storeId)).paymentConfig.update({
        where: { id: row.id, storeId },
        data: {
          connectionTest: stored as unknown as Prisma.InputJsonValue,
          healthStatus: result.ok ? 'healthy' : result.code === 'unreachable' ? 'degraded' : 'down',
          lastHealthCheck: new Date(stored.at),
          updatedBy: actor.userId,
        },
      })
    );
    clearProviderCaches(storeId);
  } else {
    await runInStoreScope(storeId, () =>
      shippingCarrierService.testConnection(storeId, provider as never)
    );
  }
  await auditLog({
    action: 'provider_activation.test_run',
    storeId,
    userId: actor.userId,
    resourceType: 'provider_activation_request',
    resourceId: provider,
    details: { storeId, provider },
    ip: actor.ip,
    userAgent: actor.userAgent,
  });
  const conn = await withStore(storeId, () => loadConnection(storeId, provider, entry.kind));
  const last = conn ? lastTestOf(conn) : null;
  if (!last) throw new AppError(500, 'TEST_NOT_RECORDED', 'The connection test left no result');
  return last;
}

/** The store's open request for a provider, or a 404/409 the route can return. */
async function openRequest(storeId: string, provider: string): Promise<RequestRow> {
  const row = await findOpenRequest(storeId, provider);
  if (!row) throw new AppError(404, 'NOT_FOUND', 'No open activation request for this provider');
  return row;
}

/**
 * Activate for this store: allowed only when the store's LATEST test passed for exactly the
 * credentials stored now. The check and the write share one transaction.
 */
export async function activateForStore(
  storeId: string,
  provider: string,
  actor: ActivationActor
): Promise<PublicActivationRequest> {
  activatableEntry(provider);
  // A blocked provider is unblocked first (its own button); never a 404/409 about a request that no longer exists.
  await assertNotBlocked(storeId, provider);
  const entry = requestableEntry(provider);
  let testedMode = 'sandbox';
  const updated = await withStore(storeId, async () => {
    const req = await openRequest(storeId, provider);
    if (req.status === 'activated') return req;
    const conn = await loadConnection(storeId, provider, entry.kind);
    if (conn) testedMode = lastTestOf(conn)?.mode ?? testedMode;
    const passed =
      conn !== null &&
      (conn.kind === 'payments'
        ? connectionTestIsCurrent(conn.row as unknown as ConnectableRow)
        : carrierTestIsCurrent(conn.row as unknown as ConnectableCarrierRow));
    if (!passed) {
      throw new AppError(
        409,
        'CONNECTION_NOT_TESTED',
        'Run the test: the latest Test connection must pass with the credentials stored now'
      );
    }
    return decideRequest(req.id, storeId, {
      status: 'activated',
      decidedById: actor.userId,
      decidedAt: new Date(),
      note: null,
    });
  });
  clearProviderCaches(storeId);
  // Super-admin OVERRIDE (kept on purpose: goodwill / a merchant who cannot self-serve). Still needs the store's own
  // passing test (no force past the money gate), and now leaves the same ledger row as a self-activation.
  await appendActivationLedger({
    storeId,
    provider,
    action: 'activated_admin',
    mode: testedMode,
    ref: updated.id,
  }).catch(err => logger.error({ err, storeId, provider }, '[ACTIVATION] ledger row not written'));
  await auditLog({
    action: 'provider_activation.activated',
    storeId,
    userId: actor.userId,
    resourceType: 'provider_activation_request',
    resourceId: updated.id,
    details: { storeId, provider },
    ip: actor.ip,
    userAgent: actor.userAgent,
  });
  await notifyMerchant(storeId, provider, 'activated', undefined, actor);
  return toPublic(updated);
}

// ---------------------------------------------------------------------------
// Self-service activation (A7)
// ---------------------------------------------------------------------------

/** The activation ledger lives in `provider_verification_events` (append-only for these ops: migration 20261202000200). */
const ACTIVATION_LEDGER_PREFIX = 'activation.';
type ActivationLedgerAction = 'activated_self' | 'activated_admin' | 'deactivated' | 'unblocked';
const ACTIVATE_TOOL = 'provider.activate';
/** The confirm token is bound to the signed-in merchant session, not to an API key (the MCP binds a key id here). */
const CONFIRM_KEY_ID = 'merchant-session';

/** A catalog provider a merchant may connect and turn on (any non-manual one, verified or not: PROVIDERS-3). */
function activatableEntry(provider: string) {
  const entry = getProviderEntry(provider);
  if (!entry) throw new AppError(404, 'UNKNOWN_PROVIDER', `Unknown provider "${provider}"`);
  if (entry.manual) throw new AppError(422, 'NO_CREDENTIALS', `${provider} needs no activation`);
  return entry;
}

function rowEnabled(conn: NonNullable<Awaited<ReturnType<typeof loadConnection>>>): boolean {
  return conn.kind === 'payments'
    ? Boolean((conn.row as { isEnabled?: boolean }).isEnabled)
    : Boolean((conn.row as { enabled?: boolean }).enabled);
}

/** Append one row to the activation ledger. Throws: the caller decides whether the action may stand without it. */
async function appendActivationLedger(e: {
  storeId: string;
  provider: string;
  action: ActivationLedgerAction;
  mode: string;
  ref: string | null;
}): Promise<void> {
  await prisma.providerVerificationEvent.create({
    data: {
      provider: e.provider,
      sourceStoreId: e.storeId,
      op: `${ACTIVATION_LEDGER_PREFIX}${e.action}`,
      ok: true,
      mode: e.mode === 'live' ? 'live' : 'sandbox',
      counted: false,
      ref: e.ref,
    },
  });
}

/** Activation ledger rows, newest first by default (one read site: the prisma-sites ratchet). */
function readLedger(
  where: Prisma.ProviderVerificationEventWhereInput,
  take: number,
  order: 'asc' | 'desc' = 'desc'
) {
  return prisma.providerVerificationEvent.findMany({
    where,
    orderBy: [{ createdAt: order }, { id: order }],
    take,
    select: { op: true, provider: true, createdAt: true },
  });
}

/**
 * THE CLAIM of an activation (the first write of `confirmSelfActivation`, before anything is switched on). The authority is the
 * database, not a lock: `provider_activation_requests` carries a UNIQUE (store, provider) over its live rows (`requested` |
 * `activated`), so exactly one activation per store + provider can exist at a time, whoever confirms and with whichever token.
 *   - an open `requested` row is claimed by ONE conditional update (count must be 1);
 *   - no open row: a new `activated` row is inserted, and the loser of a race hits the unique index;
 *   - an open `activated` row WITHOUT its ledger row is a crash between the claim and the ledger: the retry finishes it
 *     (`healing`), writing the ledger row exactly once; one WITH its ledger row is a finished activation (409).
 * A lost race is always 409 ALREADY_ACTIVE, never a 500, and the loser has switched nothing on or off.
 */
/**
 * How long a claim by ANOTHER claimant may sit without its ledger row before it counts as an orphan any confirm may finish. The
 * claimant's own retry never waits. A winner takes milliseconds, and the claimant's token dies in 2 minutes (CONFIRM_TOKEN_TTL_MS),
 * so 15 minutes only ever frees a claim whose claimant did not come back.
 */
const CLAIM_STALE_MS = 15 * 60 * 1000;

async function claimActivation(
  storeId: string,
  provider: string,
  actor: ActivationActor,
  claimant: string | null
): Promise<{ requestId: string; healing: boolean }> {
  const already = () =>
    new AppError(409, 'ALREADY_ACTIVE', `${provider} is already turned on for this store`);
  const data = {
    status: 'activated',
    decidedById: actor.userId,
    decidedAt: new Date(),
    note: null,
    claimToken: claimant,
  };
  return withStore(storeId, async () => {
    const open = await findOpenRequest(storeId, provider);
    if (open?.status === 'activated') {
      const recorded = await readLedger(
        {
          provider,
          sourceStoreId: storeId,
          ref: open.id,
          op: { in: [`${ACTIVATION_LEDGER_PREFIX}activated_self`] },
        },
        1
      );
      // A RECORDED activation is NOT a live claim (PROVIDERS-ACTIVATION-3, amended): the caller has already checked the provider
      // is off, so this confirm is a merchant turning it back on after an edit or a mode switch disabled it - shipped behaviour
      // that reuses this row. The duplicate guard is that ON check plus the ledger's unique key (provider, store, ref), so the
      // second confirm enables idempotently and appends nothing.
      if (recorded.length > 0) return { requestId: open.id, healing: true };
      // HEALING IS KEYED BY IDENTITY, not by a clock: the claim row records the confirm token that claimed it. A retry carrying that
      // SAME token (the merchant resending the attempt whose process died) finishes the half-done activation at once; ANY OTHER
      // claimant is refused 409 while the claim is young, because it may be a winner still mid-flight (claim, enable, ledger). Only
      // when the claimant never returns, a claim older than CLAIM_STALE_MS (an orphan: its token is single-use and expires in 2 min, so
      // nobody else can finish it) may be finished by another confirm.
      const ownClaim = claimant !== null && open.claimToken === claimant;
      const claimedAt = open.decidedAt ? open.decidedAt.getTime() : 0;
      // A row with NO claim token was decided by an ADMIN activation (the request queue), not by a confirm mid-flight: there is
      // nobody to race, and the merchant's own confirm is what turns the approved provider on. Only a row that carries a claim
      // token can be a winner still in flight, so only that one is refused while the claim is young.
      const adminDecided = !open.claimToken;
      if (!ownClaim && !adminDecided && Date.now() - claimedAt < CLAIM_STALE_MS) throw already();
      return { requestId: open.id, healing: true };
    }
    if (open) {
      // ONE conditional statement (provider-claims.ts): only a still-`requested` row can be claimed, the loser matches nothing
      const won = await withSavepoint(() =>
        claimRequestedActivation(prisma, open.id, storeId, data)
      );
      if (!won) throw already();
      return { requestId: open.id, healing: false };
    }
    try {
      const row = await withSavepoint(() =>
        createRequest(storeId, { provider, requestedById: actor.userId, ...data })
      );
      return { requestId: row.id, healing: false };
    } catch (err) {
      if (isP2002(err)) throw already();
      throw err;
    }
  });
}

/** Append the `activated_self` row once per activation: the unique key makes a repeat a no-op ("already recorded"). */
async function appendActivationLedgerOnce(e: Parameters<typeof appendActivationLedger>[0]) {
  try {
    await withSavepoint(() => appendActivationLedger(e));
  } catch (err) {
    if (!isP2002(err)) throw err;
  }
}

/**
 * "Blocked by admin": a super-admin deactivate sticks. The flag IS the newest ledger row of this store + provider among
 * the ADMIN decisions (`activation.deactivated` until a later activated_admin / unblocked row), so it needs no schema
 * change and cannot be edited (the ledger is append-only on Postgres and D1). A merchant's own `activated_self` row never
 * lifts a block: it is not an admin decision, so it is not read here (a self-activation that raced a deactivation cannot
 * hide it). An unreadable ledger is a refusal (503), never a pass.
 */
const BLOCK_DECISION_OPS = ['activated_admin', 'deactivated', 'unblocked'].map(
  a => `${ACTIVATION_LEDGER_PREFIX}${a}`
);
/** The store's providers an admin turned off and has not lifted (provider -> when), from the same admin-decision rows. */
async function blockedProviders(storeId: string): Promise<Map<string, Date>> {
  const rows = await readLedger({ sourceStoreId: storeId, op: { in: BLOCK_DECISION_OPS } }, 500);
  const newest = new Map<string, { op: string; at: Date }>();
  for (const r of rows)
    if (!newest.has(r.provider)) newest.set(r.provider, { op: r.op, at: r.createdAt });
  const out = new Map<string, Date>();
  for (const [provider, v] of newest) {
    if (v.op === `${ACTIVATION_LEDGER_PREFIX}deactivated`) out.set(provider, v.at);
  }
  return out;
}
async function assertNotBlocked(storeId: string, provider: string): Promise<void> {
  let last: { op: string } | undefined;
  try {
    [last] = await readLedger(
      { provider, sourceStoreId: storeId, op: { in: BLOCK_DECISION_OPS } },
      1
    );
  } catch (err) {
    logger.error({ err, storeId, provider }, '[ACTIVATION] ledger unreadable: refusing to turn on');
    throw new AppError(
      503,
      'PROVIDER_STATE_UNAVAILABLE',
      'Try again shortly; the provider was not turned on'
    );
  }
  if (last?.op === `${ACTIVATION_LEDGER_PREFIX}deactivated`) {
    throw new AppError(
      409,
      'PROVIDER_BLOCKED',
      `${provider} was turned off for this store by the Ebda Store team. Contact support to have it unblocked.`
    );
  }
}

/**
 * The rule at the OFF -> ON write itself: a provider the Ebda Store team turned off stays off until an admin unblocks or
 * activates it, whoever calls the writer (settings routes, the assistant, the confirm step). Manual providers (COD,
 * InstaPay, manual delivery) and turning OFF never read the ledger. The caller passes its own write and a forced-off
 * write: check, write ON, check again, and if a block landed in between switch it off and refuse. Both sides write
 * before they re-read (deactivate: block row, then re-read the provider), so one of the two always sees the other and no
 * lock is needed (an in-memory lock would not span Workers isolates).
 */
export async function enableWithBlockCheck<T>(
  storeId: string,
  provider: string,
  write: () => Promise<T>,
  switchOff: () => Promise<unknown>
): Promise<T> {
  const entry = getProviderEntry(provider);
  if (!entry || entry.manual) return write();
  await assertNotBlocked(storeId, provider);
  const out = await write();
  try {
    await assertNotBlocked(storeId, provider);
  } catch (err) {
    await switchOffOrPage(storeId, provider, switchOff);
    throw err;
  }
  return out;
}

/**
 * The one way a provider is forced off after a refused or failed enable (and by the admin turn-off): the off write is tried twice,
 * and when both fail ops is paged (P1) because the provider may still be ON. Returns whether it is off now.
 */
async function switchOffOrPage(
  storeId: string,
  provider: string,
  switchOff: () => Promise<unknown>,
  storeName: string = storeId
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await switchOff();
      return true;
    } catch (err) {
      logger.error({ err, storeId, provider, attempt }, '[ACTIVATION] could not switch off');
    }
  }
  await sendAlert({
    level: 'p1',
    scope: 'store',
    store: { id: storeId, name: storeName },
    source: 'provider.activation.compensation_failed',
    title: `Could not switch off ${provider}`,
    body: `${storeName}: ${provider} may be ON when it should be off. Switch it off for this store.`,
    context: { provider, storeId },
  }).catch(() => undefined);
  return false;
}

/** Refuse before any write when the provider is blocked (a create-enabled path). Manual providers pass. */
export async function assertProviderMayTurnOn(storeId: string, provider: string): Promise<void> {
  const entry = getProviderEntry(provider);
  if (!entry || entry.manual) return;
  await assertNotBlocked(storeId, provider);
}

/** Force a provider OFF for checkout: no merge, no gate, no compare-and-swap, so it cannot lose a race with a save. */
async function forceProviderOff(
  storeId: string,
  provider: string,
  kind: 'payments' | 'shipping',
  userId: string
): Promise<void> {
  await withStore(storeId, async () => {
    if (kind === 'payments') {
      await (
        await storeWriter(storeId)
      ).paymentConfig.updateMany({
        where: { storeId, provider },
        data: { isEnabled: false, updatedBy: userId },
      });
    } else {
      await shippingCarrierService.forceCarrierOff(storeId, provider as never);
    }
  });
  clearProviderCaches(storeId);
}

/**
 * The super-admin OVERRIDE on the legacy enable routes (`/toggle`, the carrier PUT) leaves the same append-only ledger row as
 * every other activation (`activation.activated_admin`, which also lifts a "blocked by admin" flag). Call it AFTER the enable
 * write: if the row cannot be written, `revert` switches the provider off again and the error propagates, so "enabled"
 * never exists without its ledger row.
 */
export async function recordAdminEnable(args: {
  storeId: string;
  provider: string;
  mode: string;
  revert: () => Promise<void>;
}): Promise<void> {
  try {
    await appendActivationLedger({
      storeId: args.storeId,
      provider: args.provider,
      action: 'activated_admin',
      mode: args.mode,
      ref: null,
    });
  } catch (err) {
    await args.revert().catch(async e => {
      // money review M3: the provider stays ON with no ledger row. Never silent: page ops at once, and the daily
      // `reconcileUnledgeredEnables` keeps reporting it until someone acts.
      logger.error(
        { e, storeId: args.storeId, provider: args.provider },
        '[ACTIVATION] could not switch off after a failed ledger write'
      );
      await sendAlert({
        level: 'p1',
        source: 'provider.activation.unledgered_enable',
        title: `Provider ${args.provider} is ON with no activation ledger row`,
        body: `Store ${args.storeId}: a super-admin enable of ${args.provider} could not write its activation ledger row, and switching it back off failed too. The provider is enabled for checkout without its audit row. Switch it off or record the activation from /provider-activation.`,
        context: { storeId: args.storeId, provider: args.provider },
      }).catch(() => undefined);
    });
    throw err;
  }
}

/**
 * Money review M3 (the sweep half): every enabled API provider of every store must have an activation ledger row
 * (`activated_self` / `activated_admin`). A config CREATED after the ledger went live (its first row ever) cannot be
 * enabled without one by any path, so one without is reported (P1, one alert per run listing them). Configs created
 * before the ledger existed were enabled by the old paths and are not flagged. Report only: switching a live gateway off
 * is an operator's decision.
 */
export async function reconcileUnledgeredEnables(): Promise<
  Array<{ storeId: string; provider: string }>
> {
  const first = await readLedger(
    {
      op: {
        in: [
          `${ACTIVATION_LEDGER_PREFIX}activated_self`,
          `${ACTIVATION_LEDGER_PREFIX}activated_admin`,
        ],
      },
    },
    1,
    'asc'
  );
  const liveSince = first[0]?.createdAt;
  if (!liveSince) return []; // the ledger has no row yet: nothing can be measured against it
  const onD1 = await platformHubOnD1();
  const directory = onD1 ? await listDirectoryStores() : await storeDirectory();
  const missing: Array<{ storeId: string; provider: string }> = [];
  for (const store of directory) {
    try {
      const db = await storeDb(store.id);
      const rows = await withStore(store.id, async () => [
        ...(
          await db.paymentConfig.findMany({
            where: { storeId: store.id, isEnabled: true },
            select: { provider: true, createdAt: true },
          })
        ).map(r => ({ provider: r.provider, createdAt: r.createdAt })),
        ...(
          await db.shippingCarrierConfig.findMany({
            where: { storeId: store.id, enabled: true },
            select: { carrier: true, createdAt: true },
          })
        ).map(r => ({ provider: r.carrier, createdAt: r.createdAt })),
      ]);
      for (const r of rows) {
        const entry = getProviderEntry(r.provider);
        if (!entry || entry.manual || r.createdAt < liveSince) continue;
        const has = await readLedger(
          {
            provider: r.provider,
            sourceStoreId: store.id,
            op: {
              in: [
                `${ACTIVATION_LEDGER_PREFIX}activated_self`,
                `${ACTIVATION_LEDGER_PREFIX}activated_admin`,
              ],
            },
          },
          1
        );
        if (has.length === 0) missing.push({ storeId: store.id, provider: r.provider });
      }
    } catch (err) {
      logger.warn({ err, storeId: store.id }, '[ACTIVATION] ledger reconcile skipped a store');
    }
  }
  if (missing.length > 0) {
    await sendAlert({
      level: 'p1',
      source: 'provider.activation.unledgered_enable',
      title: `${missing.length} enabled provider(s) have no activation ledger row`,
      body: `Enabled for checkout without the activation row every enable path writes: ${missing
        .slice(0, 20)
        .map(m => `${m.storeId}/${m.provider}`)
        .join(', ')}. Switch each off or record its activation from /provider-activation.`,
      context: { count: missing.length },
    }).catch(() => undefined);
  }
  return missing;
}

/** Switch the provider on/off FOR CHECKOUT. Enabling goes through the exact gate of the settings routes. */
async function setProviderEnabled(
  storeId: string,
  provider: string,
  kind: 'payments' | 'shipping',
  enabled: boolean,
  actor: ActivationActor
): Promise<void> {
  // Turning OFF never reads the ledger and never goes through a merge-save.
  if (!enabled) return forceProviderOff(storeId, provider, kind, actor.userId);
  await enableWithBlockCheck(
    storeId,
    provider,
    () =>
      withStore(storeId, async () => {
        if (kind === 'payments') {
          const row = await (
            await storeDb(storeId)
          ).paymentConfig.findFirst({ where: { provider, storeId } });
          if (!row) throw new AppError(404, 'NOT_FOUND', 'The store has not saved credentials');
          assertEnableAllowed(row as unknown as ConnectableRow);
          await (
            await storeWriter(storeId)
          ).paymentConfig.update({
            where: { id: row.id, storeId },
            data: { isEnabled: true, updatedBy: actor.userId },
          });
        } else {
          // the carrier writer is itself guarded; this outer guard covers the payments branch and keeps one rule here
          await shippingCarrierService.upsertCarrierConfig(storeId, provider as never, {
            enabled: true,
          });
        }
      }),
    () => forceProviderOff(storeId, provider, kind, actor.userId)
  );
  clearProviderCaches(storeId);
}

/** A plain bilingual sentence for a failed check. AI only explains the measured code; the fixed sentence is the fallback. */
async function triageFailure(
  storeId: string,
  provider: string,
  test: LastTest
): Promise<{ en: string; ar: string; source: 'ai' | 'fixed' }> {
  const view = describeConnectionCheck({ ok: false, code: test.code });
  // Nothing to fix on the merchant side when the provider is simply unreachable: the fixed sentence says so.
  if (test.code !== 'unreachable') {
    try {
      const ai = await AIService.triageProviderCheck({
        storeId,
        provider,
        mode: test.mode,
        code: test.code,
        reasonEn: view.messageEn,
      });
      return { ...ai, source: 'ai' };
    } catch (err) {
      logger.warn({ err, storeId, provider }, '[ACTIVATION] AI triage unavailable, fixed sentence');
    }
  }
  return { en: view.messageEn, ar: view.messageAr, source: 'fixed' };
}

type ActivationPreview =
  | {
      outcome: 'ready';
      provider: string;
      mode: string;
      testAt: string;
      /** The check passed but the provider has no safe test call: usable, not proven. */
      unverifiedConnection: boolean;
      confirmToken: string;
      expiresInSeconds: number;
    }
  | {
      outcome: 'failed';
      provider: string;
      code: string;
      check: ConnectionCheckView;
      triage: { en: string; ar: string; source: 'ai' | 'fixed' };
    };

function confirmSubject(storeId: string, provider: string, userId: string, test: LastTest) {
  return {
    tool: ACTIVATE_TOOL,
    storeId,
    keyId: CONFIRM_KEY_ID,
    userId,
    // The previewed payload: this provider, in this mode, proven by exactly this test run.
    argsHash: hashConfirmArgs({ provider, mode: test.mode, testAt: test.at }),
  };
}

/**
 * Step 1 of "Test and turn on". The SERVER runs the check with the stored credentials (nothing in a request
 * body can make a test pass). A pass returns a single-use confirm token; a failure returns a plain sentence
 * and no token, so a failing provider can never be turned on from here.
 */
export async function previewSelfActivation(
  storeId: string,
  provider: string,
  actor: ActivationActor
): Promise<ActivationPreview> {
  const entry = activatableEntry(provider);
  const conn = await withStore(storeId, () => loadConnection(storeId, provider, entry.kind));
  if (!conn || !(conn.row as { credentials?: string | null }).credentials) {
    throw new AppError(
      422,
      'CREDENTIALS_REQUIRED',
      'Save your credentials for this provider before turning it on'
    );
  }
  if (rowEnabled(conn)) {
    throw new AppError(409, 'ALREADY_ACTIVE', `${provider} is already turned on for this store`);
  }
  await assertNotBlocked(storeId, provider);
  const test = await runTestForStore(storeId, provider, actor);
  if (!test.ok) {
    await reportConnectionCheck({ storeId, provider, mode: test.mode, code: test.code });
    return {
      outcome: 'failed',
      provider,
      code: test.code,
      check: describeConnectionCheck({ ok: false, code: test.code }),
      triage: await triageFailure(storeId, provider, test),
    };
  }
  return {
    outcome: 'ready',
    provider,
    mode: test.mode,
    testAt: test.at,
    unverifiedConnection: test.code === 'no_check',
    confirmToken: signConfirmToken(confirmSubject(storeId, provider, actor.userId, test)),
    expiresInSeconds: Math.floor(CONFIRM_TOKEN_TTL_MS / 1000),
  };
}

/**
 * Step 2: verify + consume the token, re-check the gate against the CURRENT stored test, enable the provider for
 * checkout, then append the ledger row. A failure after the enable switches it off again (compensating rollback),
 * so "enabled" never exists without its ledger row. Requires an Idempotency-Key (same key = the first answer).
 */
export async function confirmSelfActivation(
  store: { id: string; name: string },
  provider: string,
  input: { confirmToken: string; idempotencyKey: string | undefined },
  actor: ActivationActor
): Promise<{ replayed: boolean; activated: true; provider: string; mode: string }> {
  const storeId = store.id;
  const entry = activatableEntry(provider);
  let compensationFailed = false;
  const { replayed, value } = await withIdempotencyKey(
    `provider-activate:${storeId}:${provider}`,
    input.idempotencyKey,
    async () => {
      const conn = await withStore(storeId, () => loadConnection(storeId, provider, entry.kind));
      if (!conn) throw new AppError(404, 'NOT_FOUND', 'The store has not saved credentials');
      // The claimant of a half-done activation may be retrying it: its claim row records the token that made it. (The token is
      // only READ here, to tell a retry from a new confirm; it is verified below before anything is changed.)
      const claimant = confirmTokenId(input.confirmToken);
      const openClaim = await withStore(storeId, () => findOpenRequest(storeId, provider));
      const ownClaim = Boolean(
        claimant && openClaim?.status === 'activated' && openClaim.claimToken === claimant
      );
      // The provider's state as this request met it. A provider that is ALREADY on is not this request's doing, so its failure
      // path must never switch it off (a replay of the same token, or a re-enable that found it on again).
      const wasOn = rowEnabled(conn);
      if (wasOn && !ownClaim) {
        throw new AppError(
          409,
          'ALREADY_ACTIVE',
          `${provider} is already turned on for this store`
        );
      }
      // Before the token is looked at, so a blocked store never burns (or learns anything from) a token.
      await assertNotBlocked(storeId, provider);
      const last = lastTestOf(conn);
      if (!last || !last.ok || !last.current) {
        throw new AppError(
          409,
          'CONNECTION_NOT_TESTED',
          'Test the connection again: the latest test must pass with the credentials stored now'
        );
      }
      if (
        !verifyConfirmToken(
          input.confirmToken,
          confirmSubject(storeId, provider, actor.userId, last)
        )
      ) {
        throw new AppError(
          409,
          'CONFIRMATION_INVALID',
          'Confirm again: this confirmation is expired or does not match what is being turned on'
        );
      }
      // The claimant's own retry has already consumed its token (that is what made the claim); everyone else consumes it here.
      if (!ownClaim) {
        let first: boolean;
        try {
          first = await consumeConfirmToken(input.confirmToken);
        } catch {
          throw new AppError(
            503,
            'CONFIRMATION_UNAVAILABLE',
            'Try again shortly; nothing was changed'
          );
        }
        if (!first) {
          throw new AppError(409, 'CONFIRMATION_USED', 'This confirmation was already used');
        }
      }
      const everBefore = (
        await readLedger(
          {
            provider,
            op: {
              in: [
                `${ACTIVATION_LEDGER_PREFIX}activated_self`,
                `${ACTIVATION_LEDGER_PREFIX}activated_admin`,
              ],
            },
          },
          1
        )
      ).length;
      // THE CLAIM comes first: one activation per store + provider wins here (a different valid token confirmed at the same
      // time loses with 409 ALREADY_ACTIVE and has switched nothing on or off), then the enable, then the keyed ledger row.
      const { requestId, healing } = await claimActivation(storeId, provider, actor, claimant);
      let enabled = false;
      try {
        // Armed BEFORE the call - whatever the enable did before it threw, the catch below forces the provider off - but only
        // when this request is the one turning it on. A no-op enable on a provider that was already on (a replay of the same
        // token, an idempotent re-enable) leaves the flag false, so a failed ledger append cannot take a live gateway offline.
        enabled = !wasOn;
        await setProviderEnabled(storeId, provider, entry.kind, true, actor);
        // A block that landed since the enable: refuse here, so the catch below switches it off and fails the request
        // (this append never reads like a decision that overrides the block: `activated_self` lifts nothing).
        await assertNotBlocked(storeId, provider);
        await appendActivationLedgerOnce({
          storeId,
          provider,
          action: 'activated_self',
          mode: last.mode,
          ref: requestId,
        });
        // One more look after the row is written: if the Ebda team blocked it meanwhile the provider ends off, so say so
        // (409) instead of answering "activated". The catch below keeps it off and closes the request.
        await assertNotBlocked(storeId, provider);
      } catch (err) {
        // The request must not stay `activated` without its ledger row: mark it failed (status `rejected` + note,
        // the table's check constraint has no `failed`), whatever step threw. A healing retry leaves the claimed request
        // as it was, so the next retry can finish it.
        if (!healing) {
          const failedId = requestId;
          await withStore(storeId, () =>
            decideRequest(failedId, storeId, {
              status: 'rejected',
              note: 'activation failed before it was recorded',
              decidedAt: new Date(),
            })
          ).catch(e =>
            logger.error({ e, storeId, provider }, '[ACTIVATION] could not mark the request failed')
          );
        }
        if (enabled) {
          // the off write is unconditional and never reads the ledger; the shared helper tries it twice and pages ops
          const off = await switchOffOrPage(
            storeId,
            provider,
            () => setProviderEnabled(storeId, provider, entry.kind, false, actor),
            store.name
          );
          if (!off) compensationFailed = true;
        }
        throw err;
      }
      await auditLog({
        action: 'provider_activation.self_activated',
        storeId,
        userId: actor.userId,
        resourceType: 'provider_activation_request',
        resourceId: requestId ?? provider,
        details: { storeId, provider, mode: last.mode, testAt: last.at },
        ip: actor.ip,
        userAgent: actor.userAgent,
      });
      // Decision PROVIDERS-3: the first connection of a provider nobody has verified yet pages ops (P1).
      void (async () => {
        if (await isProviderVerified(provider)) return;
        await sendAlert({
          level: 'p1',
          scope: 'store',
          store,
          source: 'provider.activation.first_connection',
          title:
            everBefore === 0
              ? `First connection of ${provider}`
              : `Unverified provider turned on: ${provider}`,
          body: `${store.name} turned on ${provider} (${last.mode}) after its own passing connection test. ${everBefore === 0 ? 'No store had connected this provider before. ' : ''}Watch its first real order.`,
          context: { provider, mode: last.mode, storeId, first: everBefore === 0 },
        });
      })().catch(() => undefined);
      return { activated: true as const, provider, mode: last.mode };
    },
    () => compensationFailed,
    { required: true }
  );
  return { replayed, ...value };
}

/**
 * Super-admin OVERRIDE (kept on purpose, annotated): turn a provider off for one store and close any activated
 * request, with a note the merchant is shown. Appends a ledger row.
 */
export async function deactivateForStore(
  storeId: string,
  provider: string,
  note: string,
  actor: ActivationActor
): Promise<{ provider: string; wasEnabled: boolean }> {
  const entry = activatableEntry(provider);
  const conn = await withStore(storeId, () => loadConnection(storeId, provider, entry.kind));
  const wasEnabled = conn !== null && rowEnabled(conn);
  const open = await withStore(storeId, async () => {
    const row = await findOpenRequest(storeId, provider);
    if (row?.status !== 'activated') return null;
    await decideRequest(row.id, storeId, {
      status: 'rejected',
      note,
      decidedById: actor.userId,
      decidedAt: new Date(),
    });
    return row;
  });
  if (!wasEnabled && !open) {
    throw new AppError(409, 'NOT_ACTIVE', `${provider} is not turned on for this store`);
  }
  // The block (ledger row) first: if switching off then fails, the flag already stops any re-enable.
  await appendActivationLedger({
    storeId,
    provider,
    action: 'deactivated',
    mode: conn ? (lastTestOf(conn)?.mode ?? 'sandbox') : 'sandbox',
    ref: null,
  });
  // Re-read AFTER the block row: a confirm that enabled in between is seen here and switched off (a confirm that enables
  // later meets the block in its own re-check). The earlier read only decides whether there was anything to deactivate.
  const after = await withStore(storeId, () => loadConnection(storeId, provider, entry.kind));
  if (wasEnabled || (after !== null && rowEnabled(after))) {
    const off = await switchOffOrPage(storeId, provider, () =>
      setProviderEnabled(storeId, provider, entry.kind, false, actor)
    );
    if (!off) {
      throw new AppError(
        503,
        'PROVIDER_STILL_ON',
        `The block was recorded, but ${provider} could not be switched off. Ops was paged. Press Turn off again.`
      );
    }
  }
  await auditLog({
    action: 'provider_activation.deactivated',
    storeId,
    userId: actor.userId,
    resourceType: 'provider_activation_request',
    resourceId: provider,
    details: { storeId, provider, note, wasEnabled },
    ip: actor.ip,
    userAgent: actor.userAgent,
  });
  await notifyMerchant(storeId, provider, 'deactivated', note, actor);
  return { provider, wasEnabled };
}

/** Reject with a note the merchant is shown; the provider stays disabled. */
export async function rejectForStore(
  storeId: string,
  provider: string,
  note: string,
  actor: ActivationActor
): Promise<PublicActivationRequest> {
  requestableEntry(provider);
  const updated = await withStore(storeId, async () => {
    const req = await openRequest(storeId, provider);
    if (req.status !== 'requested') {
      throw new AppError(409, 'ALREADY_DECIDED', 'This request is already activated');
    }
    return decideRequest(req.id, storeId, {
      status: 'rejected',
      note,
      decidedById: actor.userId,
      decidedAt: new Date(),
    });
  });
  clearProviderCaches(storeId);
  await auditLog({
    action: 'provider_activation.rejected',
    storeId,
    userId: actor.userId,
    resourceType: 'provider_activation_request',
    resourceId: updated.id,
    details: { storeId, provider, note },
    ip: actor.ip,
    userAgent: actor.userAgent,
  });
  await notifyMerchant(storeId, provider, 'rejected', note, actor);
  return toPublic(updated);
}

/** Super-admin: lift a "blocked by admin" flag (the merchant can then run Test and turn on again). */
export async function unblockForStore(
  storeId: string,
  provider: string,
  actor: ActivationActor
): Promise<{ provider: string }> {
  activatableEntry(provider);
  try {
    await assertNotBlocked(storeId, provider);
    throw new AppError(409, 'NOT_BLOCKED', `${provider} is not blocked for this store`);
  } catch (err) {
    if (!(err instanceof AppError) || err.code !== 'PROVIDER_BLOCKED') throw err;
  }
  await appendActivationLedger({
    storeId,
    provider,
    action: 'unblocked',
    mode: 'sandbox',
    ref: null,
  });
  await auditLog({
    action: 'provider_activation.unblocked',
    storeId,
    userId: actor.userId,
    resourceType: 'provider_activation_request',
    resourceId: provider,
    details: { storeId, provider },
    ip: actor.ip,
    userAgent: actor.userAgent,
  });
  return { provider };
}

/** Email the store owner the decision (platform sender, bilingual). Best effort, never throws. */
async function notifyMerchant(
  storeId: string,
  provider: string,
  decision: 'activated' | 'rejected' | 'deactivated',
  note: string | undefined,
  actor: ActivationActor
): Promise<void> {
  try {
    if (await isDemoStore(storeId)) return; // a showroom has no merchant to tell
    const store = await asOperator(actor.userId, async () => {
      if (await platformHubOnD1()) {
        // directory facts from D1, the owner's address from the identity service
        const g = await gateRead(storeId, null);
        if (!g) return null;
        const [owner] = await getAccountsBrief([g.store.ownerId]);
        return { name: g.store.name, owner: owner ? { email: owner.email } : null };
      }
      return prisma.store.findUnique({
        where: { id: storeId },
        select: { name: true, owner: { select: { email: true } } },
      });
    });
    const to = store?.owner?.email;
    if (!to) return;
    const label = getProviderEntry(provider)?.name;
    const en = label?.en ?? provider;
    const ar = label?.ar ?? provider;
    const subject =
      decision === 'activated'
        ? `${en} is active on your store / ${ar} اتفعّلت على متجرك`
        : decision === 'deactivated'
          ? `${en} was turned off on your store / ${ar} اتقفلت على متجرك`
          : `About your ${en} request / بخصوص طلب تفعيل ${ar}`;
    const bodyEn =
      decision === 'activated'
        ? `${en} is now active for ${store?.name}. You can switch it on from your payment / shipping settings.`
        : decision === 'deactivated'
          ? `${en} was turned off on ${store?.name} by the Ebda Store team. ${note ?? ''}`
          : `We could not activate ${en} yet. ${note ?? ''}`;
    const bodyAr =
      decision === 'activated'
        ? `${ar} اتفعّلت على ${store?.name}. تقدر تشغّلها من إعدادات الدفع / الشحن.`
        : decision === 'deactivated'
          ? `فريق Ebda Store قفل ${ar} على ${store?.name}. ${note ?? ''}`
          : `لسه مقدرناش نفعّل ${ar}. ${note ?? ''}`;
    await emailQueue.enqueue(null, {
      to,
      subject,
      text: `${bodyAr}\n\n${bodyEn}`,
      html: `<p dir="rtl">${escapeHtml(bodyAr)}</p><p>${escapeHtml(bodyEn)}</p>`,
    });
  } catch (err) {
    logger.error({ err, storeId, provider, decision }, '[ACTIVATION] could not email the merchant');
  }
}
