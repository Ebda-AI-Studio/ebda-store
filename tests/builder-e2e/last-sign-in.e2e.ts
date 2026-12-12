/**
 * After a sign-in the browser holds the cookies of the person who signed in, whatever earlier answers are still on their way: in
 * a real browser, with real cookies and answers that the stand-in sends late (mock-people.mjs).
 */
import { randomUUID } from 'node:crypto';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';

const API = `http://localhost:${process.env.MOCK_API_PORT || 4510}`;
const PAGE = '/stores/0a0b0c0d-0000-4000-8000-00000000e2e0/products/new';
const LOGIN = `/login?returnTo=${encodeURIComponent(PAGE)}`;
const SECOND = { identity: 'second', store: 'second' };

const control = (context: BrowserContext, path: string, data = {}) =>
  context.request.post(`${API}/__people/${path}`, { data });
const log = async (context: BrowserContext) =>
  (await (await context.request.get(`${API}/__people/log`)).json()).data as {
    end: string;
    as: string | null;
  }[];
const count = async (context: BrowserContext, end: string) =>
  (await log(context)).filter(l => l.end === end).length;
/** The sign-in has sent its own exchange: from here on the late answers come after it. */
const exchangeOfSignIn = (context: BrowserContext, timeout = 20_000) =>
  expect
    .poll(
      async () => {
        const ends = (await log(context)).map(l => l.end);
        return ends.includes('login') && ends.lastIndexOf('session') > ends.indexOf('login');
      },
      { timeout }
    )
    .toBe(true);
const cookies = async (context: BrowserContext) => {
  const jar = await context.cookies(API);
  const of = (name: string) => jar.find(c => c.name === name)?.value ?? null;
  return { identity: of('e2e_identity'), store: of('e2e_store') };
};

test.beforeEach(async ({ context, baseURL }, info) => {
  test.skip(info.project.name !== 'en-1280', 'nothing here depends on the layout or the language');
  await context.addCookies([
    { name: 'e2e_people', value: randomUUID(), url: API },
    { name: 'e2e_identity', value: 'first', url: API, httpOnly: true, sameSite: 'Lax' },
    { name: 'admin-lang', value: 'en', url: baseURL! },
  ]);
  await context.addInitScript(() => localStorage.setItem('hadSession', '1'));
});

async function signIn(page: Page) {
  await page.locator('input[type=email]').fill('second@example.test', { timeout: 60_000 });
  await page.locator('input[type=password]').fill('made-up');
  await page.locator('input[type=password]').press('Enter');
}

for (const end of ['token', 'session']) {
  test(`a late ${end} answer changes nothing after the sign-in`, async ({ context, page }) => {
    await control(context, 'hold', { end });
    await page.goto(LOGIN);
    await expect.poll(() => count(context, end), { timeout: 60_000 }).toBe(1);
    await signIn(page);
    await exchangeOfSignIn(context);
    await control(context, 'release');
    await page.waitForTimeout(500);
    await expect.poll(() => cookies(context)).toEqual(SECOND);
    await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
    expect(await cookies(context)).toEqual(SECOND);
  });
}

test('two tabs: the other tab stops, closes its page and sends nothing more', async ({
  context,
  page: first,
}) => {
  await first.goto(PAGE);
  await expect(first.locator('form').first()).toBeVisible({ timeout: 60_000 });
  await context.clearCookies({ name: 'e2e_store' });
  await control(context, 'hold', { end: 'session' });
  const before = await count(context, 'session');
  await first.evaluate(() => void window.dispatchEvent(new Event('offline')));
  await expect.poll(() => count(context, 'session')).toBe(before + 1);
  const second = await context.newPage();
  await second.goto(LOGIN);
  await signIn(second);
  await exchangeOfSignIn(context);
  await control(context, 'release');
  await second.waitForTimeout(500);
  await expect(first).toHaveURL(/\/login\?ended=again/, { timeout: 60_000 });
  await expect.poll(() => cookies(context)).toEqual(SECOND);
  await expect(second).not.toHaveURL(/\/login/, { timeout: 60_000 });
  expect(await cookies(context)).toEqual(SECOND);
});

test('a closed tab keeps nobody waiting', async ({ context, page: first }) => {
  await control(context, 'hold', { end: 'session' });
  await first.goto(LOGIN);
  await expect.poll(() => count(context, 'session'), { timeout: 60_000 }).toBe(1);
  const second = await context.newPage();
  await first.close();
  await context.clearCookies({ name: 'e2e_identity' });
  await second.goto(LOGIN);
  await signIn(second);
  // The closed tab's answer is let go only after the sign-in has sent its own exchange, and within the 3 s a living tab is given.
  await exchangeOfSignIn(context, 2_500);
  await control(context, 'release');
  await second.waitForTimeout(500);
  await expect.poll(() => cookies(context)).toEqual(SECOND);
});

test('the browser takes no cookie from a request that was stopped', async ({ context, page }) => {
  await context.clearCookies({ name: 'e2e_identity' });
  await page.goto(LOGIN);
  const url = `${API}/api/v1/auth/session`;
  const bearer = (sub: string) =>
    `Bearer x.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.x`;
  for (let i = 0; i < 40; i += 1) {
    await control(context, 'hold', { end: 'session' });
    const before = await count(context, 'session');
    await page.evaluate(
      ([to, Authorization]) => {
        const stop = new AbortController();
        const request = fetch(to!, {
          method: 'POST',
          credentials: 'include',
          headers: { Authorization: Authorization! },
          signal: stop.signal,
        }).catch(() => undefined);
        Object.assign(window, { stopRequest: () => (stop.abort(), request) });
      },
      [url, bearer('first')]
    );
    await expect.poll(() => count(context, 'session')).toBe(before + 1);
    // The answer leaves the server around the moment the request is stopped, a little earlier or later each time.
    const released = control(context, 'release');
    await page.waitForTimeout(i % 4);
    await page.evaluate(() =>
      (window as unknown as { stopRequest: () => Promise<unknown> }).stopRequest()
    );
    await released;
    await page.evaluate(
      async ([to, Authorization]) => {
        await new Promise(resolve => setTimeout(resolve, 250)); // as long as a stopped turn stays taken
        await fetch(to!, {
          method: 'POST',
          credentials: 'include',
          headers: { Authorization: Authorization! },
        });
      },
      [url, bearer('second')]
    );
    expect((await cookies(context)).store).toBe('second');
  }
  // And an answer that comes long after the request was stopped.
  await control(context, 'hold', { end: 'session' });
  const before = await count(context, 'session');
  await page.evaluate(
    ([to, Authorization]) => {
      const stop = new AbortController();
      Object.assign(window, { stopRequest: () => stop.abort() });
      void fetch(to!, {
        method: 'POST',
        credentials: 'include',
        headers: { Authorization: Authorization! },
        signal: stop.signal,
      }).catch(() => undefined);
    },
    [url, bearer('first')]
  );
  await expect.poll(() => count(context, 'session')).toBe(before + 1);
  await page.evaluate(() => (window as unknown as { stopRequest: () => void }).stopRequest());
  await control(context, 'release');
  await page.waitForTimeout(1_000);
  expect((await cookies(context)).store).toBe('second');
});
