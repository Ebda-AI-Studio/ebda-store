/**
 * What keeps a store suspended (SUSPEND-TWO-HOLDS-1222). Two things can, independently of each other:
 *  - the PLATFORM hold (`platformSuspendedReason`): an admin suspended the store. Only an admin ends it.
 *  - the BILLING pause (`billingSuspendedReason`): unpaid, or over the plan's store limit. Billing ends it, or an admin does.
 * A store is open again only when neither is left. Before this, one status and one billing reason stood for both, so paying the
 * bill reopened a store an admin had suspended, and its owner could then delete it.
 *
 * This file is the ONE writer of a suspension and of its end; every condition is inside the write itself.
 * tests/unit/store-opening-writers.test.ts fails when other code suspends a store or ends a suspension.
 */
import { withStore, type Prisma } from '@ebda/database';
import { heldByPlatform } from '../lib/platform-hold';
import { storeUpdateMany } from '../lib/repo-factory';
import { reportAndRetryStoreUpdate } from '../lib/store-update-retry';
import { AppError } from '../middleware/error-handler';
import { guardStatusChange } from './store-opening';

export type BillingSuspendReason = 'unpaid' | 'over_store_limit';

const NO_BILL = { billingSuspendedReason: null, billingSuspendedAt: null } as const;
const NO_HOLD = { platformSuspendedReason: null, platformSuspendedAt: null } as const;

async function write(
  storeId: string,
  where: Prisma.StoreWhereInput,
  data: Prisma.StoreUpdateManyMutationInput
): Promise<boolean> {
  const { count } = await withStore(storeId, tx =>
    // Once D1 has the change, the caches and notices must still run. A throw here left a paid store closed: the retry saw no pause
    // left to end, and the hourly repair then copied the old `suspended` back into D1, where it reads as our suspension.
    storeUpdateMany(tx, { where: { ...where, id: storeId }, data }, err =>
      reportAndRetryStoreUpdate(storeId, err)
    )
  );
  return count > 0;
}

/**
 * The store's Durable Object keeps a copy of the status, written after the D1 row. Two writers at the same moment (a payment and an
 * admin) can finish their copies in the other order, and the shop would stay open on its copy while D1 says suspended. So copy the
 * status D1 holds NOW: exactly one of these conditions is true, and it writes the value that is already there.
 */
async function copyStatus(storeId: string): Promise<void> {
  for (const status of ['suspended', 'active', 'inactive'] as const)
    if (await write(storeId, { status }, { status })) return;
}

/** One conditional write; true = the row was in that state and changed. */
async function change(
  storeId: string,
  where: Prisma.StoreWhereInput,
  data: Prisma.StoreUpdateManyMutationInput
): Promise<boolean> {
  if (!(await write(storeId, where, data))) return false;
  if (data.status !== undefined) await copyStatus(storeId);
  return true;
}

/**
 * Billing pauses a store. An open store closes. A store an admin already holds stays as it is, and the bill is written down, so
 * that lifting the hold does not open a store that owes. Not for a store that was closed when it was suspended: it was not trading,
 * and a bill on it would make a later payment publish it. Compare-and-set, so a second run changes nothing.
 */
export async function pauseForBilling(
  storeId: string,
  reason: BillingSuspendReason,
  now: Date
): Promise<boolean> {
  const bill = { billingSuspendedReason: reason, billingSuspendedAt: now };
  // An open store is not held, so whatever an earlier release left on the row is stale and goes with this write.
  if (
    await change(
      storeId,
      { status: 'active', deletedAt: null },
      { status: 'suspended', ...bill, ...NO_HOLD }
    )
  )
    return true;
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({
      where: { id: storeId },
      select: {
        status: true,
        settings: true,
        billingSuspendedReason: true,
        platformSuspendedReason: true,
      },
    })
  );
  if (!store || store.billingSuspendedReason != null || !heldByPlatform(store)) return false;
  const closed =
    (store.settings as { suspendedWhileClosed?: unknown } | null)?.suspendedWhileClosed === true;
  if (closed) return false;
  return change(
    storeId,
    { status: 'suspended', billingSuspendedReason: null, deletedAt: null },
    // Suspended with no reason on the row: an admin did it on the previous release. Say so, or the bill would hide the hold.
    store.platformSuspendedReason == null ? { ...bill, platformSuspendedReason: 'admin' } : bill
  );
}

/**
 * Billing ends its own pause. `open` = nothing else held the store; `held` = the bill is settled and the store stays closed,
 * because the platform holds it; null = there was no pause of this kind. The two writes exclude each other; the last try covers an
 * admin who lifts the hold between them.
 */
export async function endBillingPause(
  storeId: string,
  reason: BillingSuspendReason
): Promise<'open' | 'held' | null> {
  const paused = { status: 'suspended', billingSuspendedReason: reason } as const;
  const open = () =>
    change(storeId, { ...paused, platformSuspendedReason: null }, { status: 'active', ...NO_BILL });
  if (await open()) return 'open';
  if (await change(storeId, { ...paused, platformSuspendedReason: { not: null } }, { ...NO_BILL }))
    return 'held';
  return (await open()) ? 'open' : null;
}

/**
 * An admin sets a store's status. `suspended` puts the platform hold on, over a billing pause too. `active` ends the hold, and only
 * the hold: with a bill on record the store stays paused for it. A store that ONLY billing paused can still be opened by an admin;
 * its pause then goes from the row, so billing can pause it again. `inactive` closes the store whatever held it: with a pause left
 * on the row, the next payment would open a store the admin closed. Call `written` after the caches are cleared.
 */
export async function setStatusAsAdmin(
  storeId: string,
  next: 'active' | 'inactive' | 'suspended',
  now: Date = new Date()
): Promise<{ written: () => Promise<void> }> {
  // The write names the state it was decided on: a payment or another admin in between makes it miss, and we decide again.
  for (let attempt = 0; attempt < 3; attempt++) {
    const store = await withStore(storeId, tx =>
      tx.store.findUnique({
        where: { id: storeId },
        select: {
          status: true,
          billingSuspendedReason: true,
          platformSuspendedReason: true,
          platformSuspendedAt: true,
        },
      })
    );
    if (!store) throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found');
    // AFTER the read above, on every attempt: it notes whether the store was closed, so it must see the state the write is tied to.
    const guard = await guardStatusChange(storeId, next);
    const seen = {
      status: store.status,
      billingSuspendedReason: store.billingSuspendedReason,
      platformSuspendedReason: store.platformSuspendedReason,
    };
    const staysPaused =
      next === 'active' && heldByPlatform(store) && store.billingSuspendedReason != null;
    const data: Prisma.StoreUpdateManyMutationInput =
      next === 'suspended'
        ? {
            status: 'suspended',
            platformSuspendedReason: 'admin',
            platformSuspendedAt: heldByPlatform(store) ? (store.platformSuspendedAt ?? now) : now,
          }
        : staysPaused
          ? { ...NO_HOLD }
          : { status: guard.status, ...NO_HOLD, ...NO_BILL };
    if (await change(storeId, seen, data))
      return { written: staysPaused ? async () => {} : guard.written };
    await copyStatus(storeId); // the status we read is the copy: bring it in line before we decide again
  }
  throw new AppError(409, 'STORE_STATUS_CHANGED', 'The store changed meanwhile. Try again');
}
