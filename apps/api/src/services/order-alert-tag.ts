/**
 * The Orders app's new-order alert goes to every phone tagged `store_id = <shop>` and shows the order number, the
 * customer's name and the total. Removing a staff member therefore takes that tag off the PERSON at OneSignal (the
 * app links each phone to the person's id), which works while their phone is off. A tag pointing at another shop
 * is left alone.
 */
import { config } from '../config';
import logger from '../lib/logger';
import { sendAlert } from './alerts.service';

/** One limit for all tries: a staff removal waits for this. */
const DEADLINE_MS = 6000;

async function clearTag(storeId: string, userId: string, signal: AbortSignal): Promise<void> {
  const url = `https://api.onesignal.com/apps/${config.onesignalOrdersAppId}/users/by/external_id/${encodeURIComponent(userId)}`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Key ${config.onesignalOrdersRestApiKey}`,
  };

  const found = await fetch(url, { headers, signal });
  if (found.status === 404) return; // never turned alerts on
  if (!found.ok) throw new Error(`OneSignal view user: ${found.status}`);
  const user = (await found.json()) as { properties?: { tags?: { store_id?: string } } };
  if (user.properties?.tags?.store_id !== storeId) return;

  const res = await fetch(url, {
    method: 'PATCH',
    headers,
    // An empty value deletes a tag ("To delete a tag, set its value to an empty string", OneSignal's
    // edit-tags-with-external-user-id page; the update-user page does not say it either way).
    body: JSON.stringify({ properties: { tags: { store_id: '' } } }),
    signal,
  });
  if (!res.ok) throw new Error(`OneSignal update user: ${res.status}`);
}

/** Never throws: the membership is already gone, and a failure here must not report the removal as failed. */
export async function dropOrderAlertTag(storeId: string, userId: string): Promise<void> {
  if (!config.onesignalOrdersAppId || !config.onesignalOrdersRestApiKey) return;
  let lastErr: unknown;
  const signal = AbortSignal.timeout(DEADLINE_MS);
  for (let attempt = 0; attempt < 3 && !signal.aborted; attempt++) {
    try {
      await clearTag(storeId, userId, signal);
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  logger.error({ err: lastErr, storeId, userId }, 'staff removal: order alert tag not cleared');
  void sendAlert({
    level: 'p1',
    source: 'staff.remove.order_alert_tag_failed',
    title: 'A removed staff member may still receive order alerts',
    body: 'Membership was removed but the Orders alert tag could not be cleared. Delete the store_id tag of this user in the Orders OneSignal app.',
    context: { storeId, userId },
  }).catch(() => undefined);
}
