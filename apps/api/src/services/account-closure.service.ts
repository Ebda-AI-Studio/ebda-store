import { AppError } from '../middleware/error-handler';
import {
  erasureEnabled,
  runErasure,
  type ErasureEnv,
  type ErasureSurface,
  type LedgerEntry,
  type MerchantSubject,
} from '../cf/erasure';
import logger from '../lib/logger';
import { liveBilledStoresOf } from './account-closure-guard';
import { ownerStillOwnsStores, type OwnedStore } from './account-closure-stores';

/**
 * Merchant / staff account closure (M-024, Ruling M024-1): the TRIGGER for the PDPL erasure job (`cf/erasure/job.ts`),
 * which had no caller. Flag-gated by `PDPL_CF_ERASURE_ENABLED`: while the flag is off the request is recorded (an audit
 * row, so it is never lost and ops can run it the day the flag is on), ops is alerted, and the caller gets a 503
 * `ERASURE_NOT_ENABLED` with an honest message; nothing is erased (S3, 2026-11-12 audit: it used to answer 202 and the
 * UI told the user the account was closed while every byte of PII stayed).
 *
 * Closing an account NEVER erases a store (Ruling ACCOUNT-CLOSE-2). An owner who still owns one, whatever its plan or
 * status, is refused with every store named and the way on: delete the store with its own confirm steps and 14 days
 * (store-deletion.service.ts), then close the account. Only the login is erased here. A deleted store no longer counts.
 */
export interface ClosureDeps {
  env: ErasureEnv;
  /** Every store the user owns that is not deleted. */
  ownedStoreIds(userId: string): Promise<string[]>;
  /** Name and scheduled deletion of each store, for the refusal. A throw refuses the closure too (nothing is erased). */
  describeStores(storeIds: string[]): Promise<OwnedStore[]>;
  liveBilledStoresOf?(userId: string): Promise<string[]>;
  /** The login (identity) alone. Its erase step claims again, so it never runs while a store is owned. */
  loginSurfaces(): ErasureSurface[];
  /**
   * Atomic: from here on no store can be created for this user (lib/account-closing-fence.ts). False when they own one.
   * Throws `ACCOUNT_CLOSING_LEGAL_HOLD` while the platform holds shop deletion for a legal matter, before anything is written.
   */
  claimClosing(userId: string): Promise<boolean>;
  /** Records the request when the flag is off. */
  recordRequest(userId: string, requestId: string, stores: string[]): Promise<void>;
  run?: typeof runErasure;
  alert?: (title: string, body: string) => Promise<unknown>;
  now?: () => number;
}

export type ClosureOutcome = { status: 'erased'; ledger: LedgerEntry };

const ERASURE_NOT_ENABLED_MESSAGE =
  'طلب قفل الحساب اتسجل عندنا، بس الحذف لسه ماتفعّلش، فحسابك وبياناتك لسه موجودين. هنكمّل الطلب مع الدعم. / Your closure request was recorded, but account erasure is not enabled yet: your account and data still exist. Support will complete it.';
const FAILED_AR = 'قفل الحساب ماكملش. اتسجل عندنا وهنراجعه مع الدعم.';

type OwnershipDeps = Pick<
  ClosureDeps,
  'ownedStoreIds' | 'describeStores' | 'liveBilledStoresOf' | 'now'
>;

/** The user's stores, those still billed among them, and the refusal that names them all. */
async function ownershipOf(userId: string, deps: OwnershipDeps) {
  const stores = await deps.ownedStoreIds(userId);
  const billed =
    stores.length > 0 ? await (deps.liveBilledStoresOf ?? liveBilledStoresOf)(userId) : [];
  const refusal = async () =>
    ownerStillOwnsStores(await deps.describeStores(stores), billed, (deps.now ?? Date.now)());
  return { stores, billed, refusal };
}

/**
 * ACCOUNT-CLOSE-2 for the two other routes that can end a merchant or staff account (`DELETE /auth/me`, `POST /auth/me/erase`):
 * throws the same refusal while the user owns any store. Call it before anything is changed.
 */
export async function assertOwnsNoStore(userId: string, deps: OwnershipDeps): Promise<void> {
  const { stores, refusal } = await ownershipOf(userId, deps);
  if (stores.length > 0) throw await refusal();
}

export async function closeNonCustomerAccount(
  input: { userId: string; requestId: string },
  deps: ClosureDeps
): Promise<ClosureOutcome> {
  const owned = await ownershipOf(input.userId, deps);
  const { billed, refusal } = owned;
  let { stores } = owned;
  if (billed.length > 0) throw await refusal();
  // Flag off comes before the owned-store refusal: a store cannot be deleted then either, so the request must be recorded.
  if (!erasureEnabled(deps.env)) {
    await deps.recordRequest(input.userId, input.requestId, stores);
    logger.error(
      { requestId: input.requestId, stores: stores.length, rule: 'S3' },
      'account closure requested but PDPL_CF_ERASURE_ENABLED is off: nothing erased, request recorded'
    );
    if (deps.alert) {
      await deps
        .alert(
          'account closure NOT erased: PDPL erasure flag off',
          `A merchant/staff closure was requested (request ${input.requestId}, ${stores.length} store(s)). PDPL_CF_ERASURE_ENABLED is not "true", so nothing was erased and the user was told so (503 ERASURE_NOT_ENABLED). Once the flag is on the user can close the account again; stores they still own have to be deleted first.`
        )
        .catch(() => undefined);
    }
    throw new AppError(503, 'ERASURE_NOT_ENABLED', ERASURE_NOT_ENABLED_MESSAGE);
  }
  if (stores.length > 0) throw await refusal();
  // Before the claim: a missing binding must not leave an account marked as closing.
  const surfaces = deps.loginSurfaces();
  if (!(await deps.claimClosing(input.userId))) {
    // A store was created since the read above.
    stores = await deps.ownedStoreIds(input.userId);
    throw await refusal();
  }
  // The request id is the subject's own, so a replay short-circuits on the ledger.
  const subject: MerchantSubject = {
    kind: 'merchant',
    requestId: input.requestId,
    storeId: '',
    ownerUserId: input.userId,
  };
  const ledger = await (deps.run ?? runErasure)(deps.env, surfaces, subject, {
    alert: deps.alert,
  });
  if (ledger.status !== 'done') throw new AppError(503, 'CLOSURE_INCOMPLETE', FAILED_AR);
  return { status: 'erased', ledger };
}
