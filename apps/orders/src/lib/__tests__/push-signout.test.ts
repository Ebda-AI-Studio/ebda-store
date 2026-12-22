import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
const sdk = vi.hoisted(() => ({
  logout: vi.fn(),
  login: vi.fn(),
  addTag: vi.fn(),
  removeTag: vi.fn(),
  optOut: vi.fn(),
  optIn: vi.fn(),
}));
const subscription = vi.hoisted(() => ({ optedIn: true }));
const user = vi.hoisted(() => ({
  externalId: undefined as string | undefined,
  onesignalId: undefined as string | undefined,
}));
vi.mock('react-onesignal', () => ({
  default: {
    logout: sdk.logout,
    login: sdk.login,
    Notifications: { permission: true, requestPermission: async () => true },
    User: {
      get externalId() {
        return user.externalId;
      },
      get onesignalId() {
        return user.onesignalId;
      },
      addTag: sdk.addTag,
      removeTag: sdk.removeTag,
      PushSubscription: Object.assign(subscription, { optOut: sdk.optOut, optIn: sdk.optIn }),
    },
  },
}));

import { disableOrderPush, enableOrderPush, retryDelay, syncStoreTag } from '../push';

/** How long a link may take before the phone is reported as off. */
const LINK_TIMEOUT_MS = 10_000;
const PERSON = 'ebda-orders-push-person';

/** The real SDK: `login` sets the external id at once, and resolves even when the server never confirmed. */
function serverNeverConfirms() {
  sdk.login.mockImplementation(async (id: string) => {
    calls.push('login');
    user.externalId = id;
    user.onesignalId = undefined;
  });
}

beforeEach(() => {
  calls.length = 0;
  subscription.optedIn = true;
  user.externalId = 'user-1';
  user.onesignalId = 'os-user-1';
  for (const [name, fn] of Object.entries(sdk)) {
    fn.mockReset();
    fn.mockImplementation(async (id?: string) => {
      calls.push(name);
      if (name === 'optOut') subscription.optedIn = false;
      if (name === 'optIn') subscription.optedIn = true;
      if (name === 'logout') {
        user.externalId = undefined;
        user.onesignalId = undefined;
      }
      if (name === 'login') {
        user.externalId = id;
        user.onesignalId = `os-${id}`;
      }
    });
  }
  // The phone is already linked to user-1; anyone else is a change of person.
  const stored = new Map([[PERSON, 'user-1']]);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
    removeItem: (k: string) => void stored.delete(k),
  });
  vi.stubGlobal('window', { PushManager: {} });
  vi.stubGlobal('navigator', { serviceWorker: {} });
  vi.stubGlobal('Notification', { permission: 'granted' });
  vi.stubEnv('NEXT_PUBLIC_ONESIGNAL_ORDERS_APP_ID', 'app-orders');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('signing out of the Orders app', () => {
  // Opt out FIRST: after logout the SDK holds it in a queue. Tags belong to the PERSON, so the tag is removed only
  // once this phone has left the person.
  it('turns this phone off, unlinks it, then clears the shop tag', async () => {
    await disableOrderPush();
    expect(calls).toEqual(['optOut', 'logout', 'removeTag']);
    expect(sdk.removeTag).toHaveBeenCalledWith('store_id');
    expect(localStorage.getItem(PERSON)).toBeNull();
  });

  it('leaves the tag when the phone cannot be unlinked, and the phone is already off', async () => {
    sdk.logout.mockRejectedValue(new Error('offline'));
    await disableOrderPush();
    expect(subscription.optedIn).toBe(false);
    expect(sdk.removeTag).not.toHaveBeenCalled();
  });

  it('is called by the sign-out button', () => {
    const src = readFileSync(resolve(__dirname, '../auth.tsx'), 'utf8');
    const body = src.slice(src.indexOf('async function logout()'));
    expect(body.slice(0, body.indexOf('router.push'))).toContain('disableOrderPush()');
  });
});

describe('the next sign-in', () => {
  it('links a phone with permission, then opts it back in and tags it', async () => {
    subscription.optedIn = false;
    await expect(syncStoreTag('store-b', 'user-1')).resolves.toBe(false);
    expect(calls).toEqual(['login', 'optIn', 'addTag']);
  });

  // Alerts stay off from a change of person until the new person's link is confirmed.
  it('turns alerts off when another person signs in, until that person is linked', async () => {
    sdk.login.mockRejectedValue(new Error('offline'));
    await expect(syncStoreTag(null, 'user-2')).resolves.toBe(true);
    expect(calls).toEqual(['optOut']);

    calls.length = 0;
    sdk.login.mockImplementation(async (id: string) => {
      calls.push('login');
      user.externalId = id;
      user.onesignalId = `os-${id}`;
    });
    await expect(syncStoreTag('store-b', 'user-2')).resolves.toBe(false);
    expect(calls).toEqual(['optOut', 'login', 'optIn', 'addTag']);
  });

  it('never counts a link the server did not confirm, on the first try or the second', async () => {
    serverNeverConfirms();
    await expect(syncStoreTag('store-b', 'user-2')).resolves.toBe(true);
    await expect(syncStoreTag('store-b', 'user-2')).resolves.toBe(true);
    expect(sdk.optIn).not.toHaveBeenCalled();
    expect(sdk.addTag).not.toHaveBeenCalled();
    expect(localStorage.getItem(PERSON)).toBe('user-1');
  });

  // A repeat login with the same id sends nothing, so without starting over "trying again" would be untrue.
  it('really tries again after the server refused', async () => {
    serverNeverConfirms();
    await syncStoreTag('store-b', 'user-2');
    calls.length = 0;
    sdk.login.mockImplementation(async (id: string) => {
      calls.push('login');
      // The SDK sends nothing for an id it already names.
      if (user.externalId === id) return;
      user.externalId = id;
      user.onesignalId = `os-${id}`;
    });
    await expect(syncStoreTag('store-b', 'user-2')).resolves.toBe(false);
    expect(calls).toEqual(['optOut', 'logout', 'login', 'optIn', 'addTag']);
  });

  it('never unlinks a phone that is on', async () => {
    user.onesignalId = undefined;
    await syncStoreTag('store-b', 'user-1');
    expect(sdk.logout).not.toHaveBeenCalled();
  });

  it('links once when init and the shop sync ask together', async () => {
    await Promise.all([syncStoreTag('store-b', 'user-1'), syncStoreTag('store-b', 'user-1')]);
    expect(sdk.login).toHaveBeenCalledTimes(1);
  });

  it('reports the phone as off when turning it off never answers', async () => {
    vi.useFakeTimers();
    subscription.optedIn = false;
    sdk.optOut.mockImplementation(() => new Promise(() => {}));
    const result = syncStoreTag('store-b', 'user-2');
    await vi.advanceTimersByTimeAsync(LINK_TIMEOUT_MS);
    await expect(result).resolves.toBe(true);
    expect(sdk.login).not.toHaveBeenCalled();
  });

  it('does not link the person who signed out while the link was starting', async () => {
    let turnedOff = () => {};
    sdk.optOut.mockImplementationOnce(() => new Promise<void>(done => (turnedOff = done)));
    const result = syncStoreTag('store-b', 'user-2');
    await vi.waitFor(() => expect(sdk.optOut).toHaveBeenCalled());
    await disableOrderPush();
    turnedOff();
    await result;
    expect(sdk.login).not.toHaveBeenCalled();
    expect(localStorage.getItem(PERSON)).toBeNull();
  });

  it('does not log back in the person who signed out while a retry was unlinking', async () => {
    serverNeverConfirms();
    await syncStoreTag('store-b', 'user-2');
    let unlinked = () => {};
    sdk.logout.mockImplementationOnce(() => new Promise<void>(done => (unlinked = done)));
    sdk.login.mockClear();
    const result = syncStoreTag('store-b', 'user-2');
    await vi.waitFor(() => expect(sdk.logout).toHaveBeenCalled());
    await disableOrderPush();
    unlinked();
    await result;
    expect(sdk.login).not.toHaveBeenCalled();
  });

  // The SDK's local value may add an opt-out and never prevent one.
  it('turns alerts off with no stored person, even when the SDK already names the new one', async () => {
    localStorage.removeItem(PERSON);
    user.externalId = 'user-2';
    serverNeverConfirms();
    await syncStoreTag('store-b', 'user-2');
    expect(subscription.optedIn).toBe(false);
  });

  it('turns alerts off when the SDK names someone else than the stored person', async () => {
    user.externalId = 'user-9';
    sdk.login.mockRejectedValue(new Error('offline'));
    await syncStoreTag('store-b', 'user-1');
    expect(subscription.optedIn).toBe(false);
  });

  it('keeps the alerts of the same person when the link call fails', async () => {
    sdk.login.mockRejectedValue(new Error('offline'));
    await expect(syncStoreTag('store-b', 'user-1')).resolves.toBe(false);
    expect(sdk.optOut).not.toHaveBeenCalled();
  });

  it('reports the phone as off when the link never answers', async () => {
    vi.useFakeTimers();
    sdk.login.mockImplementation(() => new Promise(() => {}));
    const result = syncStoreTag('store-b', 'user-2');
    await vi.advanceTimersByTimeAsync(LINK_TIMEOUT_MS);
    await expect(result).resolves.toBe(true);
  });

  it('waits longer between tries, up to a minute', () => {
    expect([0, 1, 2, 10].map(retryDelay)).toEqual([5_000, 10_000, 20_000, 60_000]);
  });

  it('never opts in a phone that has not given permission', async () => {
    subscription.optedIn = false;
    vi.stubGlobal('Notification', { permission: 'default' });
    await expect(syncStoreTag('store-b', 'user-1')).resolves.toBe(false);
    expect(calls).toEqual([]);
  });

  // OneSignal discards an anonymous phone's tags when the person already exists, so the link comes first.
  it('links before tagging when the person turns alerts on', async () => {
    await expect(enableOrderPush('store-b', 'user-1')).resolves.toBe('subscribed');
    expect(calls).toEqual(['login', 'optIn', 'addTag']);
  });

  it('does not opt in or tag when turning alerts on cannot link the phone', async () => {
    subscription.optedIn = false;
    serverNeverConfirms();
    await expect(enableOrderPush('store-b', 'user-2')).resolves.toBe('error');
    expect(sdk.optIn).not.toHaveBeenCalled();
    expect(sdk.addTag).not.toHaveBeenCalled();
  });

  // Source checks only: the component is not rendered here.
  it('links before opting in when the app starts', () => {
    const src = readFileSync(resolve(__dirname, '../../components/OneSignalInit.tsx'), 'utf8');
    const login = src.indexOf('linkPhone(user.id)');
    expect(login).toBeGreaterThan(-1);
    expect(login).toBeLessThan(src.indexOf('PushSubscription.optIn()'));
  });

  it('tries again by itself and tells the person while alerts are off', () => {
    const src = readFileSync(resolve(__dirname, '../../components/OneSignalInit.tsx'), 'utf8');
    expect(src).toContain('syncStoreTag(selectedStoreId, userId)');
    expect(src).toContain('retryDelay(attempt)');
    expect(src).toContain('reportAlerts(isOff)');
    // A customer account gets no link, line or retries.
    expect(src).toContain("user.role !== 'customer' ? user.id : undefined");
    // A person with no shop selected must still take the phone over.
    expect(src).not.toContain('!selectedStoreId || !userId');
  });

  it('shows the line in the page flow under both headers, covering nothing', () => {
    const read = (p: string) => readFileSync(resolve(__dirname, p), 'utf8');
    expect(read('../../components/AppHeader.tsx')).toMatch(/<\/header>\s*<AlertsOffLine \/>/);
    expect(read('../../app/orders/[orderId]/page.tsx')).toMatch(/<\/header>\s*<AlertsOffLine \/>/);
    expect(read('../../components/AlertsOffLine.tsx')).not.toMatch(/fixed|absolute|sticky/);
  });
});
