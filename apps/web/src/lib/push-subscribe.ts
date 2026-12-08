import { api } from './api';

export const PUSH_SUBSCRIBED_KEY = 'push-subscribed';

/**
 * Saves a browser push subscription for this shop through the ApiClient (the handler binds the device to the
 * signed-in shopper, so it needs the token headers). "subscribed" is remembered only after the server said yes;
 * after a failed save the prompt may open again later.
 */
export async function saveSubscription(
  storeId: string,
  subscription: { toJSON(): unknown },
  post: (path: string, body: unknown) => Promise<{ success: boolean }> = api.post.bind(api),
  remember: () => void = () => localStorage.setItem(PUSH_SUBSCRIBED_KEY, '1')
): Promise<boolean> {
  const result = await post(`/public/${storeId}/push/subscribe`, subscription.toJSON());
  if (!result.success) return false;
  remember();
  return true;
}
