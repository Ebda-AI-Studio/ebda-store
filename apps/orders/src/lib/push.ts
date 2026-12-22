/**
 * Orders PWA — OneSignal push helper.
 *
 * Replaces the old VAPID web-push flow (server 403 + unreliable on iOS). We
 * MIMIC the working admin OneSignal integration (apps/admin OneSignalInit):
 * the OneSignal Web SDK owns subscription + delivery, and the backend targets
 * staff devices by a `store_id` TAG written here at enable time — no server
 * player-id storage and no server-side subscribe POST (which is the 403 path
 * the VAPID flow hit).
 *
 * OneSignal locks each app to a single `chrome_web_origin`, so the Orders PWA
 * (orders.ebda.app) uses its OWN OneSignal app, distinct from the admin
 * (store.ebda.app) and storefront (ebda.app) ones. The app
 * id comes from NEXT_PUBLIC_ONESIGNAL_ORDERS_APP_ID (Vercel env).
 *
 * SDK init runs once (idempotent) in OneSignalInit; this module owns the
 * user-gesture opt-in + tagging that EnableNotifications drives.
 */

import OneSignal from 'react-onesignal';

export type PushSupport =
  | 'supported'
  | 'unsupported' // browser lacks SW / PushManager / Notification
  | 'no-app-id'; // platform misconfig — OneSignal app id env missing

/** The Orders OneSignal app id, injected at build time. Falsy ⇒ push disabled. */
export function onesignalAppId(): string | null {
  return process.env.NEXT_PUBLIC_ONESIGNAL_ORDERS_APP_ID || null;
}

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return 'unsupported';
  if (!('serviceWorker' in navigator)) return 'unsupported';
  if (!('PushManager' in window)) return 'unsupported';
  if (typeof Notification === 'undefined') return 'unsupported';
  if (!onesignalAppId()) return 'no-app-id';
  return 'supported';
}

/** True only when this device already has an active OneSignal push opt-in. */
export async function isSubscribed(): Promise<boolean> {
  if (pushSupport() !== 'supported') return false;
  if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') return false;
  try {
    // OneSignal v16 SDK: User.PushSubscription.optedIn reflects the live state.
    return OneSignal.User?.PushSubscription?.optedIn === true;
  } catch {
    return false;
  }
}

/**
 * Request permission (from a user gesture) + opt the device in, then tag it
 * with `store_id` (so the backend's tag filter targets only this store's staff)
 * and `login(userId)` for an external-id link. MUST be called from a button
 * click — iOS/Safari requires the permission prompt to ride a user gesture.
 *
 * Returns the outcome so the caller can drive UX. The SDK must already be
 * init'd (OneSignalInit runs it post-auth) — if it isn't, we surface 'error'.
 */
export async function enableOrderPush(
  storeId: string,
  userId: string
): Promise<'subscribed' | 'denied' | 'unsupported' | 'error'> {
  const support = pushSupport();
  if (support !== 'supported') return 'unsupported';

  try {
    // Drive the native permission prompt from this user gesture. On a device
    // that already granted permission this resolves immediately. v16 SDK
    // resolves to the boolean grant state.
    const granted = await OneSignal.Notifications.requestPermission();
    if (
      granted !== true &&
      OneSignal.Notifications?.permission !== true &&
      !(typeof Notification !== 'undefined' && Notification.permission === 'granted')
    ) {
      return 'denied';
    }

    // Link to the person FIRST: the phone is turned on only after the link succeeds. The server takes the tag off a
    // removed person by this id, and OneSignal discards an anonymous phone's tags when the person already exists.
    // A failed link means 'error' below.
    if (userId) await linkPhone(userId);
    // Ensure the device is opted in (creates the push subscription).
    await OneSignal.User?.PushSubscription?.optIn?.();
    // addTag is synchronous (returns void) in the v16 SDK — don't await it.
    OneSignal.User.addTag('store_id', storeId);

    return 'subscribed';
  } catch {
    return 'error';
  }
}

/**
 * A failed sign-out opts the phone out. Permission stays granted, so the enable banner stays hidden, and init does not
 * run its opt-in again without a page reload: the next sign-in opts back in here, or it would get no alerts unnoticed.
 */
async function restoreOptIn(): Promise<void> {
  if (pushSupport() !== 'supported' || Notification.permission !== 'granted') return;
  try {
    const subscription = OneSignal.User?.PushSubscription;
    if (subscription && !subscription.optedIn) await subscription.optIn?.();
  } catch {
    // best-effort: the next shop switch or page load tries again
  }
}

/** Who this phone was last linked to, so that a change of person is seen. */
const LINKED_PERSON_KEY = 'ebda-orders-push-person';

function rememberPerson(userId: string | null): void {
  try {
    if (userId) localStorage.setItem(LINKED_PERSON_KEY, userId);
    else localStorage.removeItem(LINKED_PERSON_KEY);
  } catch {
    // no storage: every link is then treated as a change of person, the safe side
  }
}

/** How long a link may take before the person is told their alerts are off (`login` may never settle offline). */
export const LINK_TIMEOUT_MS = 10_000;

/** Wait before the next try: 5 s, doubling, at most a minute. */
export function retryDelay(attempt: number): number {
  return Math.min(5_000 * 2 ** attempt, 60_000);
}

async function switchTo(userId: string, expired: () => boolean): Promise<void> {
  let linked: string | null = null;
  try {
    linked = localStorage.getItem(LINKED_PERSON_KEY);
  } catch {
    // treated as a change of person
  }
  // Only OUR record, written after a confirmed login, may keep alerts on. The SDK's local value is set even when the
  // server never took the link, so it may add an opt-out and never prevent one.
  const sdkPerson = OneSignal.User?.externalId;
  if (linked !== userId || (sdkPerson && sdkPerson !== userId)) {
    await OneSignal.User?.PushSubscription?.optOut?.();
  }
  if (expired()) return;
  // An earlier try the server refused leaves the SDK naming this person, and a repeat `login` with the same id sends
  // nothing: start over, so a retry really is one. Only while the phone is off, so a working phone is never unlinked.
  const user = OneSignal.User;
  if (user?.externalId === userId && !user.onesignalId && !user.PushSubscription?.optedIn) {
    await OneSignal.logout();
    if (expired()) return;
  }
  await OneSignal.login(userId);
}

async function linkWithinLimit(userId: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const session = signOuts;
  try {
    await Promise.race([
      switchTo(userId, () => expired || session !== signOuts),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(new Error('push link timed out'));
        }, LINK_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  // `login` does not reject when the server refuses or is not reached, and sets the external id before the server
  // answers. The OneSignal id is what only a confirmed link has.
  if (session !== signOuts) throw new Error('signed out while linking');
  if (!OneSignal.User?.onesignalId) throw new Error('push link not confirmed');
  rememberPerson(userId);
}

/** Init and the shop sync both link at start-up: one attempt at a time, or each would restart the other's. */
let linking: { userId: string; done: Promise<void> } | null = null;
/** Counts sign-outs: a link started before one must not reach the SDK after it. */
let signOuts = 0;

/**
 * Link this phone to the signed-in person. When the person changes, alerts go off FIRST and come back only after the
 * new link is confirmed, so a phone only ever shows the alerts of the person linked to it.
 * Throws when the link fails; the caller then leaves the phone off.
 */
export function linkPhone(userId: string): Promise<void> {
  if (linking?.userId === userId) return linking.done;
  const done = linkWithinLimit(userId).finally(() => {
    if (linking?.done === done) linking = null;
  });
  linking = { userId, done };
  return done;
}

/**
 * Keep the device's `store_id` tag in sync with the currently-selected store.
 *
 * The tag decides which store's order pushes this device receives. It's set at
 * enable time, but a staff member who manages multiple stores can switch the
 * active store afterwards — without this re-tag they'd stay tagged to the store
 * they enabled on and receive ITS pushes while working in another (the
 * wrong-store / "stores getting mixed" bug). Called from OneSignalInit on every
 * selectedStoreId change. No-ops unless the device is already subscribed, so it
 * never prompts; OneSignal tags are single-valued, so this overwrites (a device
 * is only ever tagged to ONE store = the one currently open).
 */
export async function syncStoreTag(
  storeId: string | null | undefined,
  userId?: string
): Promise<boolean> {
  // True means: this phone should get alerts and does not. The caller says so and tries again.
  const granted = pushSupport() === 'supported' && Notification.permission === 'granted';
  try {
    // Link first, then opt in (see `linkPhone`), with or without a shop selected. A phone that cannot be linked is not
    // tagged either (the server could never take the tag off it).
    if (userId && granted) {
      await linkPhone(userId);
      await restoreOptIn();
    }
    if (storeId && (await isSubscribed())) OneSignal.User.addTag('store_id', storeId);
  } catch {
    // reported below; a phone still linked to this person stays on
  }
  return !!userId && granted && !OneSignal.User?.PushSubscription?.optedIn;
}

/**
 * Sign-out: this phone stops getting the shop's order alerts (they show the customer's name and the total).
 *
 * The phone is opted out FIRST: after `logout` the SDK is on a local anonymous record and a later opt-out waits in its
 * queue, so the server would not be told to stop. The next sign-in opts back in (`restoreOptIn`).
 *
 * `store_id` is a tag on the PERSON, so it is removed only after the phone was unlinked (removing it before would also
 * silence their other phones).
 */
export async function disableOrderPush(): Promise<void> {
  if (pushSupport() !== 'supported') return;
  signOuts += 1;
  linking = null;
  await OneSignal.User?.PushSubscription?.optOut?.()?.catch?.(() => undefined);
  try {
    await OneSignal.logout();
    // removeTag is synchronous (returns void) in the v16 SDK — don't await.
    OneSignal.User.removeTag('store_id');
    rememberPerson(null);
  } catch {
    // Still linked to the person, so the tag stays; the phone is already off.
  }
}
