/**
 * Tells the MERCHANT that a shopper erased their own account (ERASE-NOTICE-1221, row 3370): the admin bell plus a queued email to the
 * store owner. It takes the store id only, so no name, contact or account id can reach the notice. Each channel reads what it needs
 * itself, fails on its own and is logged: an owner who cannot be looked up costs the email, never the bell. The erasure is already
 * final when this runs and must never look failed because of a notice.
 */
import { withStore } from '@ebda/database';
import { resolveDefaultLanguage } from '@ebda/shared';
import logger from './logger';
import { socketService } from '../services/socket.service';
import { EmailService } from '../services/email.service';
import { customerSelfErasedNotice } from '../services/email-templates/customer-self-erased';

const languageOf = (settings: unknown) =>
  resolveDefaultLanguage((settings as { defaultLanguage?: string } | null)?.defaultLanguage);

async function ringBell(storeId: string): Promise<void> {
  let settings: unknown = null;
  try {
    const store = await withStore(storeId, tx =>
      tx.store.findUnique({ where: { id: storeId }, select: { settings: true } })
    );
    if (!store) return;
    settings = store.settings;
  } catch (err) {
    // The notice matters more than its language: it goes out in the default one.
    logger.warn({ err, storeId }, '[erase-notice] store language unreadable');
  }
  const language = languageOf(settings);
  socketService.notifyStore(storeId, {
    type: 'customer_self_erased',
    title: customerSelfErasedNotice.title[language],
    message: customerSelfErasedNotice.message[language],
    data: { storeId, url: `/stores/${storeId}/customers` },
    createdAt: new Date(),
  });
}

async function mailOwner(storeId: string): Promise<void> {
  const store = await withStore(storeId, tx =>
    tx.store.findUnique({
      where: { id: storeId },
      select: { name: true, settings: true, owner: { select: { email: true } } },
    })
  );
  if (!store?.owner?.email) return;
  await EmailService.sendCustomerSelfErased(storeId, {
    to: store.owner.email,
    storeName: store.name,
    language: languageOf(store.settings),
  });
}

export async function notifyMerchantOfSelfErase(storeId: string): Promise<void> {
  await ringBell(storeId).catch(err =>
    logger.warn({ err, storeId }, '[erase-notice] in-app notification failed')
  );
  await mailOwner(storeId).catch(err =>
    logger.warn({ err, storeId }, '[erase-notice] owner email failed')
  );
}
