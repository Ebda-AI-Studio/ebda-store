/**
 * The delivery rule of opening a store (DELIVERY-PRICE-BEFORE-OPEN-1): a CLOSED store (`inactive`) becomes public only after
 * its owner set a delivery price or chose free delivery. Without a price every order arrives with a delivery fee of 0 that
 * nobody decided.
 *
 * ONE place for every way to publish: `OnboardingService.goLive` (setup, billing page, dashboard, assistant), and through
 * `guardStatusChange` every admin status change (`setStatusAsAdmin`, services/store-holds.ts). A store
 * made by a super admin starts closed, so it passes here too. tests/unit/store-opening-writers.test.ts fails when a new writer
 * opens a store without this check.
 *
 * NOT checked: a store that is open (it keeps working and gets the dashboard warning), and the end of a suspension, which gives
 * back what was there: an open store is open again, a store suspended while closed is closed again and its owner publishes it.
 *
 * Every order is delivered: there is no pickup checkout and no digital product. An owner who charges nothing for delivery
 * chooses free delivery, which is a stored 0 and not "no price".
 */
import { withStore } from '@ebda/database';
import { storeDb, storePatchOnDo, storeUpdate, storeWritesToDo } from '../lib/repo-factory';
import { sendEventAfterCommit } from '../lib/inngest/send-after-commit';
import { AppError } from '../middleware/error-handler';
import { noteAdminSuspension } from './store-suspender';

const MESSAGE_EN = 'Set a delivery price or choose free delivery before your store goes live';

/** The fact the setup guide and the dashboard warning read too: one active zone or one active area rate. */
async function hasDeliveryPrice(storeId: string): Promise<boolean> {
  const db = await storeDb(storeId);
  const [zones, rates] = await Promise.all([
    db.shippingZone.count({ where: { storeId, isActive: true } }),
    db.shippingAreaRate.count({ where: { storeId, isActive: true } }),
  ]);
  return zones > 0 || rates > 0;
}

async function readStatus(storeId: string) {
  const row = await (
    await storeDb(storeId)
  ).store.findUnique({
    where: { id: storeId },
    select: {
      status: true,
      settings: true,
      billingSuspendedReason: true,
      billingSuspendedAt: true,
    },
  });
  if (!row) return null;
  const settings = (row.settings as Record<string, unknown> | null) ?? {};
  return {
    id: storeId,
    status: row.status,
    billingSuspendedReason: row.billingSuspendedReason,
    billingSuspendedAt: row.billingSuspendedAt,
    settings,
    pausedByBilling: row.billingSuspendedReason != null,
    // billing pauses open stores only (services/store-holds.ts), so the end of its pause always gives back an open store
    suspendedWhileClosed:
      settings.suspendedWhileClosed === true && row.billingSuspendedReason == null,
  };
}

/** Call before EVERY write of `status: 'active'`. Throws 400 DELIVERY_PRICE_REQUIRED for a closed store without a price. */
export async function assertDeliveryBeforeOpening(storeId: string): Promise<void> {
  const store = await readStatus(storeId);
  // An unknown store is the caller's 404; an open one is not being published, and a suspended one goes back to what it was.
  if (store?.status !== 'inactive' || (await hasDeliveryPrice(storeId))) return;
  throw new AppError(400, 'DELIVERY_PRICE_REQUIRED', MESSAGE_EN, {
    messageEn: MESSAGE_EN,
    messageAr: 'حدد سعر التوصيل أو اختار التوصيل المجاني قبل ما تنشر متجرك',
  });
}

/**
 * Call after EVERY write that opened a closed store, whoever opened it: starts the setup mails to its owner (lifecycle-emails
 * job). The fixed id makes a double click one run.
 */
export async function announceOpening(storeId: string): Promise<void> {
  await sendEventAfterCommit(
    'store-went-live',
    {
      id: `went-live-${storeId}`,
      name: 'store/went-live',
      data: { storeId, liveAt: new Date().toISOString() },
    },
    { ifUnhookable: 'send' }
  );
}

const nothing = async () => {};

/**
 * Call before every super admin write of a store's status, write the `status` it returns, and call `written` after that write:
 * it announces the opening when a closed store was opened, and does nothing for an open store or the end of a suspension.
 */
export async function guardStatusChange<S extends 'active' | 'inactive' | 'suspended'>(
  storeId: string,
  next: S
): Promise<{ status: S | 'inactive'; written: () => Promise<void> }> {
  const before = next === 'active' ? await readStatus(storeId) : null;
  const status = await allowedStatus(storeId, next);
  const opens = status === 'active' && before?.status === 'inactive';
  return { status, written: opens ? () => announceOpening(storeId) : nothing };
}

/**
 * To `active`: the check above; a store suspended while closed gets `inactive`, because its owner never published it (and could
 * not set a price while suspended). To `suspended`: remember whether the store was closed, because the status alone forgets it.
 * The note is written BEFORE the status: it is read only while the store is suspended, so a suspension that then fails leaves
 * nothing wrong.
 */
async function allowedStatus<S extends 'active' | 'inactive' | 'suspended'>(
  storeId: string,
  next: S
): Promise<S | 'inactive'> {
  if (next === 'inactive') return next;
  const store = await readStatus(storeId);
  if (next === 'active') {
    if (store?.status === 'suspended' && store.suspendedWhileClosed) return 'inactive';
    await assertDeliveryBeforeOpening(storeId);
    return next;
  }
  if (!store) return next;
  // suspended twice: the first note stands. Paused by billing: it was open, whatever an older note says.
  if (store.status === 'suspended' && !store.pausedByBilling) return next;
  await noteAdminSuspension(store);
  const suspendedWhileClosed = store.status === 'inactive';
  if ((store.settings.suspendedWhileClosed === true) === suspendedWhileClosed) return next;
  if (await storeWritesToDo(storeId)) {
    await storePatchOnDo(storeId, { json: { settings: { set: { suspendedWhileClosed } } } });
    return next;
  }
  await withStore(storeId, tx =>
    storeUpdate(tx, {
      where: { id: storeId },
      data: { settings: { ...store.settings, suspendedWhileClosed } as never },
    })
  );
  return next;
}
