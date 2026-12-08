/**
 * The delivery rule of opening a store (DELIVERY-PRICE-BEFORE-OPEN-1): a CLOSED store (`inactive`) becomes public only after
 * its owner set a delivery price or chose free delivery. Without a price every order arrives with a delivery fee of 0 that
 * nobody decided.
 *
 * ONE place for every way to publish: `OnboardingService.goLive` (setup, billing page, dashboard, assistant), and through
 * `guardStatusChange` `StoreService.setStatus`, `ProvisioningService.updateStoreStatus` and `PUT /admin/stores/:id`. A store
 * made by a super admin starts closed, so it passes here too. tests/unit/store-opening-writers.test.ts fails when a new writer
 * opens a store without this check.
 *
 * NOT checked: a store that is open (it keeps working and gets the dashboard warning), and the end of a suspension of a store
 * that WAS open (it gives back what was there). A store suspended while closed was never published: lifting that is publishing.
 *
 * Every order is delivered: there is no pickup checkout and no digital product. An owner who charges nothing for delivery
 * chooses free delivery, which is a stored 0 and not "no price".
 */
import { withStore } from '@ebda/database';
import { storeDb, storePatchOnDo, storeUpdate, storeWritesToDo } from '../lib/repo-factory';
import { AppError } from '../middleware/error-handler';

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
    select: { status: true, settings: true, billingSuspendedReason: true },
  });
  if (!row) return null;
  const settings = (row.settings as Record<string, unknown> | null) ?? {};
  return {
    status: row.status,
    settings,
    // billing suspends open stores only, so its suspension always gives back an open store
    suspendedWhileClosed:
      settings.suspendedWhileClosed === true && row.billingSuspendedReason == null,
  };
}

/** Call before EVERY write of `status: 'active'`. Throws 400 DELIVERY_PRICE_REQUIRED for a closed store without a price. */
export async function assertDeliveryBeforeOpening(storeId: string): Promise<void> {
  const store = await readStatus(storeId);
  // An unknown store is the caller's 404; an open one is not being published.
  if (!store) return;
  const publishes =
    store.status === 'inactive' || (store.status === 'suspended' && store.suspendedWhileClosed);
  if (!publishes || (await hasDeliveryPrice(storeId))) return;
  throw new AppError(400, 'DELIVERY_PRICE_REQUIRED', MESSAGE_EN, {
    messageEn: MESSAGE_EN,
    messageAr: 'حدد سعر التوصيل أو اختار التوصيل المجاني قبل ما تنشر متجرك',
  });
}

/**
 * Call before every super admin write of a store's status. To `active`: the check above. To `suspended`: remember whether the
 * store was closed, because the status alone forgets it. The note is written BEFORE the status: it is read only while the store
 * is suspended, so a suspension that then fails leaves nothing wrong.
 */
export async function guardStatusChange(
  storeId: string,
  next: 'active' | 'inactive' | 'suspended'
): Promise<void> {
  if (next === 'active') return assertDeliveryBeforeOpening(storeId);
  if (next !== 'suspended') return;
  const store = await readStatus(storeId);
  if (!store || store.status === 'suspended') return; // suspended twice: the first note stands
  const suspendedWhileClosed = store.status === 'inactive';
  if ((store.settings.suspendedWhileClosed === true) === suspendedWhileClosed) return;
  if (await storeWritesToDo(storeId)) {
    await storePatchOnDo(storeId, { json: { settings: { set: { suspendedWhileClosed } } } });
    return;
  }
  await withStore(storeId, tx =>
    storeUpdate(tx, {
      where: { id: storeId },
      data: { settings: { ...store.settings, suspendedWhileClosed } as never },
    })
  );
}
