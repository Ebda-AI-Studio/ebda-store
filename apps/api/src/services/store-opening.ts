/**
 * The delivery rule of opening a store (DELIVERY-PRICE-BEFORE-OPEN-1): a CLOSED store (`inactive`) becomes public only after
 * its owner set a delivery price or chose free delivery. Without a price every order arrives with a delivery fee of 0 that
 * nobody decided.
 *
 * ONE place for every way to publish: `OnboardingService.goLive` (setup, billing page, assistant), `StoreService.setStatus`,
 * `ProvisioningService.updateStoreStatus` and `PUT /admin/stores/:id`. A store made by a super admin starts closed, so it
 * passes here too. tests/unit/store-opening-writers.test.ts fails when a new writer opens a store without this check.
 *
 * NOT checked: a store that is open (it keeps working and gets the dashboard warning), and `suspended -> active` (the end of
 * a billing pause or of a suspension gives back what was there; it does not publish).
 *
 * Every order is delivered: there is no pickup checkout and no digital product. An owner who charges nothing for delivery
 * chooses free delivery, which is a stored 0 and not "no price".
 */
import { storeDb } from '../lib/repo-factory';
import { AppError } from '../middleware/error-handler';

export const DELIVERY_PRICE_REQUIRED = 'DELIVERY_PRICE_REQUIRED';
const MESSAGE_EN = 'Set a delivery price or choose free delivery before your store goes live';
const MESSAGE_AR = 'حدد سعر التوصيل أو اختار التوصيل المجاني قبل ما تنشر متجرك';

/** The fact the setup guide and the dashboard warning read too: one active zone or one active area rate. */
export async function hasDeliveryPrice(storeId: string): Promise<boolean> {
  const db = await storeDb(storeId);
  const [zones, rates] = await Promise.all([
    db.shippingZone.count({ where: { storeId, isActive: true } }),
    db.shippingAreaRate.count({ where: { storeId, isActive: true } }),
  ]);
  return zones > 0 || rates > 0;
}

/** Call before EVERY write of `status: 'active'`. Throws 400 DELIVERY_PRICE_REQUIRED for a closed store without a price. */
export async function assertDeliveryBeforeOpening(storeId: string): Promise<void> {
  const store = await (
    await storeDb(storeId)
  ).store.findUnique({ where: { id: storeId }, select: { status: true } });
  // An unknown store is the caller's 404; an open or suspended one is not being published.
  if (!store || store.status !== 'inactive') return;
  if (await hasDeliveryPrice(storeId)) return;
  throw new AppError(400, DELIVERY_PRICE_REQUIRED, MESSAGE_EN, {
    messageEn: MESSAGE_EN,
    messageAr: MESSAGE_AR,
  });
}
