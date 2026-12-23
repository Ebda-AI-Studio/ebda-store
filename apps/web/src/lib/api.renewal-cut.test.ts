// @vitest-environment jsdom
/**
 * Row 3526: the connection drops while a sign-in is renewed. The page may not wait for ever, one lost answer is asked
 * again at once, and a renewal with no answer is not the server saying "signed out".
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, getProfileWithMountRetries } from './api';

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const expired = () =>
  answer(401, { success: false, error: { code: 'TOKEN_EXPIRED', message: 'x' } });
const never = (signal?: AbortSignal | null) =>
  new Promise<Response>((_, reject) =>
    signal?.addEventListener('abort', () => reject(new DOMException('cut', 'AbortError')))
  );

let renewals: number;
let renewed: boolean;
function serve(renewal: (signal?: AbortSignal | null) => Promise<Response>) {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!String(url).includes('/auth/refresh'))
      return renewed ? answer(200, { success: true, data: {} }) : expired();
    renewals += 1;
    const res = await renewal(init?.signal);
    renewed = res.ok;
    return res;
  });
}
let store: Map<string, string>;

beforeEach(() => {
  renewals = 0;
  renewed = false;
  store = new Map([['hadSession', '1']]);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function call(waitMs: number) {
  let done = false;
  const request = api.get('/auth/me').catch(() => ({ success: false }));
  const result = request.then(r => {
    done = true;
    return r;
  });
  await vi.advanceTimersByTimeAsync(waitMs);
  expect(done, 'the caller is still waiting').toBe(true);
  return result;
}

it('asks once more when a renewal is never answered, and the second answer counts', async () => {
  vi.useFakeTimers();
  serve(signal =>
    renewals === 1
      ? never(signal)
      : Promise.resolve(answer(200, { success: true, data: { refreshed: true } }))
  );
  expect((await call(11_000)).success).toBe(true);
  expect(renewals).toBe(2);
  expect(store.get('hadSession')).toBe('1');
});

it('gives up after two unanswered renewals, and keeps the sign-in', async () => {
  vi.useFakeTimers();
  serve(never);
  expect(await call(26_000)).toMatchObject({ error: { code: 'RENEWAL_UNANSWERED' } });
  expect(renewals).toBe(2);
  expect(store.get('hadSession')).toBe('1');
});

it.each([
  ['the connection is off', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['the server is failing', async () => answer(503, { success: false })],
])('is not "signed out" when %s', async (_why, renewal) => {
  vi.useFakeTimers();
  serve(renewal);
  expect(await call(1_000)).toMatchObject({ error: { code: 'RENEWAL_UNANSWERED' } });
});

it('words that answer in the language of the page', async () => {
  vi.useFakeTimers();
  serve(() => Promise.reject(new TypeError('Failed to fetch')));
  document.documentElement.lang = 'ar';
  const result = await call(1_000);
  document.documentElement.lang = '';
  expect(result).toMatchObject({ error: { message: expect.stringContaining('اتصالك') } });
});

it('still says signed out when the server refuses the renewal', async () => {
  vi.useFakeTimers();
  serve(async () => answer(401, { success: false, error: { code: 'TOKEN_INVALID' } }));
  expect(await call(1_000)).toMatchObject({ error: { code: 'TOKEN_EXPIRED' } });
});

it('the page-load check does not start the two tries again', async () => {
  vi.useFakeTimers();
  serve(never);
  const result = getProfileWithMountRetries();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(await result).toMatchObject({ error: { code: 'RENEWAL_UNANSWERED' } });
  expect(renewals).toBe(2);
});

it('does not ask again when the server answered', async () => {
  vi.useFakeTimers();
  serve(async () => answer(429, { success: false, error: { code: 'RATE_LIMITED' } }));
  await call(1_000);
  expect(renewals).toBe(1);
});

it('keeps the sign-in when the answer is cut in the middle', async () => {
  serve(async () => {
    const half = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"success":true,"data":{"refre'));
        c.error(new TypeError('network error'));
      },
    });
    return new Response(half, { status: 200, headers: { 'content-type': 'application/json' } });
  });
  expect((await api.get('/auth/me')).success).toBe(false);
  // without this the case passes when no renewal is made at all
  expect(renewals).toBe(1);
  expect(store.get('hadSession')).toBe('1');
});
