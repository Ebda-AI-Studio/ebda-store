// @vitest-environment jsdom
/**
 * A sign-out the server never carried out must not look like a sign-out: the session cookie is still there, so the next
 * page load would show the account again, to whoever holds the phone by then.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

vi.mock('./StoreContext', () => ({ useStore: () => ({ store: { id: 'store-1' } }) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/ar/account' }));

function storage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}
vi.stubGlobal('localStorage', storage());
vi.stubGlobal('sessionStorage', storage());

import { AuthProvider, useAuth } from './AuthContext';

let auth: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const signedIn = json.bind(null, 200, {
  success: true,
  data: { user: { id: 'u1', role: 'customer' } },
});

let logoutAnswer: () => Promise<Response>;
beforeEach(() => {
  localStorage.setItem('hadSession', '1');
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      String(url).includes('/auth/logout') ? logoutAnswer() : Promise.resolve(signedIn())
    )
  );
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

async function signOut() {
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>
  );
  await act(async () => {});
  expect(auth.user).not.toBeNull();
  await act(async () => auth.logout().catch(() => undefined));
}

describe('sign-out', () => {
  it('shows signed out when the server did it', async () => {
    logoutAnswer = async () => json(200, { success: true });
    await signOut();
    expect(auth.user).toBeNull();
  });

  it.each([
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a server error', async () => json(500, { success: false, error: { code: 'INTERNAL' } })],
  ])('%s: the shopper is still shown signed in', async (_name, answer) => {
    logoutAnswer = answer as () => Promise<Response>;
    await signOut();
    expect(auth.user).not.toBeNull();
    // the browser still knows it has a session, so an expired access token is renewed and a retry can work
    expect(localStorage.getItem('hadSession')).toBe('1');
  });
});
