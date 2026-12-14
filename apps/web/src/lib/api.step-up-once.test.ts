// @vitest-environment jsdom
/** A wrong password at the step-up is sent ONCE (it counts towards the sign-in lockout); an expired session still heals. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';

const PATH = '/auth/passkeys/step-up';
const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
let sent: string[] = [];
function serve(stepUp: () => Response) {
  vi.stubGlobal('fetch', async (url: string) => {
    sent.push(String(url));
    return String(url).includes('/auth/refresh')
      ? answer(200, { success: true, data: { refreshed: true, csrfToken: 'c' } })
      : stepUp();
  });
}
const count = (part: string) => sent.filter(u => u.includes(part)).length;

beforeEach(() => {
  sent = [];
  const m = new Map<string, string>([['hadSession', '1']]);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

it('a wrong password is not repeated', async () => {
  serve(() => answer(401, { success: false, error: { code: 'STEP_UP_FAILED', message: 'x' } }));
  const r = await api.post(PATH, { password: 'wrong' });
  expect(r.error?.code).toBe('STEP_UP_FAILED');
  expect(count(PATH)).toBe(1);
  expect(count('/auth/refresh')).toBe(0);
});

it('an expired session is refreshed and the confirmation repeated once', async () => {
  let first = true;
  serve(() => {
    if (!first) return answer(200, { success: true, data: {} });
    first = false;
    return answer(401, { success: false, error: { code: 'TOKEN_EXPIRED', message: 'x' } });
  });
  expect((await api.post(PATH, { password: 'right' })).success).toBe(true);
  expect(count(PATH)).toBe(2);
});
