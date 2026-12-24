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
 * LEGAL-STOP-1223 does not gate this fence, on purpose. That stop is a hardcoded `true` (packages/shared/src/store-deletion-hold.ts)
 * and it is about SHOP deletion, not about a login: gating the claim on it would make closing an account impossible for as long as
 * the stop is on, and closing an account erases no store (Ruling ACCOUNT-CLOSE-2). What the fence must never do is lift a store's
 * deletion hold: `releaseAccountClosing` removes the marker and nothing else, so a deletion waiting on the legal stop stays blocked
 * after a re-activation (tests/unit/store-deletion-platform-hold.test.ts).
 */
import { randomUUID } from 'node:crypto';
import { cfBindings } from '../cf/bindings';

const d1 = () => (cfBindings() as { PLATFORM_DB?: unknown } | undefined)?.PLATFORM_DB;
/** The statements live in the query layer (packages/repo/src/platform/account-closing.ts). */
const layer = () => import('@ebda-src/repo');

export const closingKey = (userId: string) => `account_closing.${userId}`;

/** Condition of the store insert; its one parameter is `closingKey(ownerId)`. */
export const NOT_CLOSING_SQL =
  'NOT EXISTS (SELECT 1 FROM "system_settings" WHERE "key" = ?)' as const;

/**
 * Marks the account as closing. False: the user owns a live store, nothing was written, nothing may be erased. Repeatable.
 * Without a platform database there is nothing to fence: `insertDoStore` refuses to create a store there.
 */
export async function claimAccountClosing(userId: string): Promise<boolean> {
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
 * It removes the account-closing marker and nothing else: a store's pending deletion keeps its own hold.
 */
export async function releaseAccountClosing(userId: string): Promise<void> {
  const db = d1();
  if (db) await (await layer()).dropClosingMarker(db, closingKey(userId));
}
