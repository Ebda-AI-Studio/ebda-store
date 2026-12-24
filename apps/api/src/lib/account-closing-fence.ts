/**
 * The fence between closing an account and creating a store (Ruling ACCOUNT-CLOSE-2). "Owns no store" is read, then the login is
 * erased: a store created in between would be left without anybody who can sign in to it.
 *
 * Both sides are ONE statement on the platform D1, which runs its writes one after the other, so exactly one of them wins:
 *   - closing writes the marker only while the user owns no live store (`claimAccountClosing`),
 *   - `insertDoStore`, the only statement that creates a store, inserts only while there is no marker (`NOT_CLOSING_SQL`).
 * No path moves a store to another owner (tests/unit/store-owner-never-changes.test.ts); one that is added must carry the same
 * condition.
 *
 * The marker stays: after an erasure an access token may still live for some minutes, and after a failed one the user closes the
 * account again. It holds the account id and nothing else. An admin who re-activates the account removes it.
 *
 * LEGAL-STOP-1223, written around the shop-deletion hold: while that hold is on, the platform is preserving records for a legal
 * matter, so neither side of this fence moves an account. A close is refused instead of marking the account, and a re-activation
 * does not release the marker: the fence is never the way around a legal hold. Both refusals are `ACCOUNT_CLOSING_LEGAL_HOLD`, and
 * the marker that is already there is left exactly as it is.
 */
import { randomUUID } from 'node:crypto';
import { cfBindings } from '../cf/bindings';
import { storeDeletionHeld } from '../config/store-deletion-hold';
import { AppError } from '../middleware/error-handler';

const d1 = () => (cfBindings() as { PLATFORM_DB?: unknown } | undefined)?.PLATFORM_DB;
/** The statements live in the query layer (packages/repo/src/platform/account-closing.ts). */
const layer = () => import('@ebda-src/repo');

export const closingKey = (userId: string) => `account_closing.${userId}`;

/** Condition of the store insert; its one parameter is `closingKey(ownerId)`. */
export const NOT_CLOSING_SQL =
  'NOT EXISTS (SELECT 1 FROM "system_settings" WHERE "key" = ?)' as const;

const LEGAL_HOLD_AR =
  'مسح المتاجر متوقف دلوقتي على المنصة لمراجعة قانونية، فالحساب مش هيتقفل ولا هيتفتح دلوقتي. كلّم الدعم.';

/** Refuses both sides of the fence while the platform holds shop deletion for a legal matter. */
function refuseOnLegalHold(what: 'close' | 'reopen'): void {
  if (!storeDeletionHeld()) return;
  throw new AppError(
    409,
    'ACCOUNT_CLOSING_LEGAL_HOLD',
    `${LEGAL_HOLD_AR} / Shop deletion is on hold for a legal matter, so this account cannot be ${
      what === 'close' ? 'closed' : 'reopened'
    } right now. Contact support.`
  );
}

/**
 * Marks the account as closing. False: the user owns a live store, nothing was written, nothing may be erased. Repeatable.
 * Without a platform database there is nothing to fence: `insertDoStore` refuses to create a store there.
 * A legal hold throws `ACCOUNT_CLOSING_LEGAL_HOLD` before anything is written.
 */
export async function claimAccountClosing(userId: string): Promise<boolean> {
  refuseOnLegalHold('close');
  const db = d1();
  if (!db) return true;
  return (await layer()).claimClosingMarker(db, {
    id: randomUUID(),
    key: closingKey(userId),
    userId,
  });
}

export async function isAccountClosing(userId: string): Promise<boolean> {
  const db = d1();
  return !!db && (await layer()).hasClosingMarker(db, closingKey(userId));
}

/**
 * The account is active again: its owner may open stores.
 * A legal hold throws `ACCOUNT_CLOSING_LEGAL_HOLD` and leaves the marker in place: a re-activation must not be the way around it.
 */
export async function releaseAccountClosing(userId: string): Promise<void> {
  refuseOnLegalHold('reopen');
  const db = d1();
  if (db) await (await layer()).dropClosingMarker(db, closingKey(userId));
}
