import { customersById } from './jobs/store-db';
import { orderMailLanguage } from './order-contact';
import { resolveShopperLocale } from '../services/notification-dispatcher.service';

/**
 * `orderMailLanguage` down to the shop's default, for a mail that needs one answer for its subject, body and links. The shopper is
 * read only when the order itself has no language.
 */
export async function resolveOrderMailLanguage(
  storeId: string,
  order: { locale?: string | null; customerId?: string | null }
): Promise<'en' | 'ar'> {
  const placedIn = orderMailLanguage(order);
  if (placedIn) return placedIn;
  const customer = order.customerId
    ? (await customersById(storeId, [order.customerId])).get(order.customerId)
    : null;
  return resolveShopperLocale(storeId, orderMailLanguage(order, customer));
}
