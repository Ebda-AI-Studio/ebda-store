import { isDemoShowroomSlug } from '@ebda/shared';
import { config } from '../config';
import { sendEventAfterCommit } from './inngest/send-after-commit';

export const NEW_STORE_JOINED_EVENT = 'store/self-serve-created';

function canNotifyNewStore(): boolean {
  return config.nodeEnv === 'production' && process.env.DEV_STATS !== '1';
}

/** Called after a genuine merchant's self-serve provisioning succeeds, never from support provisioning or go-live. */
export async function enqueueNewStoreOpsAlert(store: { id: string; slug: string }): Promise<void> {
  // Showrooms are provisioned separately. The platform's synthetic production stores use qa-* slugs.
  if (!canNotifyNewStore() || isDemoShowroomSlug(store.slug) || store.slug.startsWith('qa-'))
    return;
  await sendEventAfterCommit(
    'new-store-ops-alert',
    {
      name: NEW_STORE_JOINED_EVENT,
      id: `new-store-ops-alert-${store.id}`,
      data: { storeId: store.id },
    },
    { ifUnhookable: 'drop' }
  );
}
