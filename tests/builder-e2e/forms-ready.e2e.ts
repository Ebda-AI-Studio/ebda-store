import { expect, test, type Page } from '@playwright/test';

/**
 * Forms wait for the page to be ready (packages/ui ReadyForm), on the merchant's public pages: with the page's files blocked, with
 * JavaScript off, and with the files some seconds late. Runs in the Builder E2E job, projects `ar-390` and `en-1280`.
 */
const TYPED = 'typed-early';
const PAGES = ['/signup', '/login', '/forgot-password'];

test.beforeEach(({}, info) => {
  test.skip(!['ar-390', 'en-1280'].includes(info.project.name), 'one phone and one desktop run');
});

function watchAddresses(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', r => seen.push(r.url()));
  page.on('framenavigated', f => seen.push(f.url()));
  return seen;
}

const gestures = ['keyboard', 'pointer'] as const;
const attemptedSend = (url: string) =>
  url.includes(TYPED) || /[?&]password=|\/api\/page-not-ready(?:[?#]|$)/.test(url);

/** Each gesture runs on its own document, so Enter cannot remove the pointer target. */
async function fillAndSend(page: Page, gesture: (typeof gestures)[number]) {
  const form = page
    .locator('form')
    .filter({ has: page.locator('[type=submit]') })
    .first();
  await expect(form).toBeVisible();
  const fields = form.locator('input:not([type=hidden]):not([type=checkbox]):not([tabindex="-1"])');
  const n = await fields.count();
  expect(n).toBeGreaterThan(0);
  for (let i = 0; i < n; i++) {
    const type = await fields.nth(i).getAttribute('type');
    await fields.nth(i).fill(type === 'email' ? `${TYPED}@example.com` : TYPED);
  }
  for (const box of await form.locator('input[type=checkbox]').all())
    await box.check({ force: true });
  const submit = form.locator('[type=submit]').first();
  await expect(submit).toBeVisible();
  await expect(submit).toBeDisabled();
  if (gesture === 'keyboard') await fields.nth(n - 1).press('Enter');
  else await submit.click({ force: true }); // send the pointer gesture even though the button is disabled
}

for (const path of PAGES) {
  for (const gesture of gestures) {
    test(`${path}: ${gesture} does not send when files never arrive`, async ({ page }) => {
      await page.route('**/_next/static/**', r => r.abort());
      const seen = watchAddresses(page);
      await page.goto(path, { waitUntil: 'commit' });
      await fillAndSend(page, gesture);
      await expect(page.locator('.page-not-ready')).toBeVisible({ timeout: 10_000 });
      expect(seen.filter(attemptedSend)).toEqual([]);
    });
  }
}

for (const gesture of gestures) {
  test(`JavaScript off: the form says so and ${gesture} sends nothing`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
    try {
      const page = await context.newPage();
      const seen = watchAddresses(page);
      await page.goto('/login');
      await fillAndSend(page, gesture);
      await expect(page.locator('.page-no-script')).toBeVisible();
      expect(seen.filter(attemptedSend)).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test('files some seconds late: typed text stays and the form then works', async ({ page }) => {
  // a signed-out visitor: the in-memory API would otherwise sign them in and leave the page
  await page.route(/\/auth\/(me|refresh)(\?|$)/, r =>
    r.fulfill({ status: 401, contentType: 'application/json', body: '{"success":false}' })
  );
  await page.route('**/_next/static/**', async r => {
    await new Promise(done => setTimeout(done, 3000));
    await r.continue();
  });
  const seen = watchAddresses(page);
  await page.goto('/login', { waitUntil: 'commit' });
  await page.locator('#email').fill(`${TYPED}@example.com`);
  await page.locator('#password').fill(TYPED);
  const submit = page.locator('form [type=submit]').first();
  await expect(submit).toBeDisabled();
  await page.locator('#password').press('Enter');
  await expect(submit).toBeEnabled({ timeout: 60_000 });
  await page.locator('#remember-me').click(); // a render: unsynced text would be erased here
  await expect(page.locator('#email')).toHaveValue(`${TYPED}@example.com`);
  await expect(page.locator('#password')).toHaveValue(TYPED);
  expect(seen.filter(u => u.includes(TYPED))).toEqual([]);
});

test('nothing moves or fades when the form becomes ready', async ({ page }) => {
  await page.route(/\/auth\/(me|refresh)(\?|$)/, r =>
    r.fulfill({ status: 401, contentType: 'application/json', body: '{"success":false}' })
  );
  await page.route(/\/_next\/static\/.*\.js/, async r => {
    await new Promise(done => setTimeout(done, 3000));
    await r.continue();
  });
  const look = () =>
    page.evaluate(() => {
      const button = document.querySelector<HTMLElement>('form [type=submit]')!;
      const form = button.closest('form')!;
      const top = form.getBoundingClientRect();
      return {
        height: Math.round(top.height),
        firstField: Math.round(form.querySelector('label')!.getBoundingClientRect().top - top.top),
        button: Math.round(button.getBoundingClientRect().top - top.top),
        opacity: getComputedStyle(button).opacity,
      };
    });
  // Not /login: it adds its passkey button under the form's button once the browser has said it knows passkeys.
  await page.goto('/forgot-password', { waitUntil: 'commit' });
  const submit = page.locator('form [type=submit]').first();
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveCSS('opacity', '1');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const before = await look();
  await expect(submit).toBeDisabled(); // `before` was really measured early
  await expect(submit).toBeEnabled({ timeout: 60_000 });
  await page.waitForTimeout(400);
  expect(before.firstField).toBe(0);
  expect(await look()).toEqual(before);
});

test('an old address with fields is cleaned, and a direct send gets a page', async ({
  page,
  request,
}) => {
  await page.goto(`/login?email=${TYPED}&password=${TYPED}&next=1`);
  expect(new URL(page.url()).search).toBe('?next=1');
  const res = await request.post('/api/page-not-ready', { form: { password: TYPED } });
  expect(res.status()).toBe(200);
  expect(await res.text()).not.toContain(TYPED);
});

test('signed-in pages and the reset link have no form in the HTML the server sends', async ({
  request,
}) => {
  const paths = ['/account/security', '/users', '/stores/s1/staff', '/onboarding'];
  for (const path of [...paths, '/reset-password?email=a%40example.com']) {
    expect(await (await request.get(path)).text(), path).not.toMatch(/<form[\s>]/);
  }
});
