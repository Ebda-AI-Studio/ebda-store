/**
 * The emailed one-time links against Next's real app router (see playwright.router-proof.config.ts).
 * Nothing here talks to an API: the pages only read their link, clean the address bar and show what the router knows.
 */
import { expect, test, type Page } from '@playwright/test';

const FIXTURE = `http://localhost:${process.env.ROUTER_PROOF_FIXTURE_PORT || 3103}`;
const ADMIN = `http://localhost:${process.env.ROUTER_PROOF_ADMIN_PORT || 3101}`;
const TOKEN = 's1~' + 'ab'.repeat(32);

// A slow machine for the timing proof: ROUTER_PROOF_CPU_SLOWDOWN=4 runs the page at a quarter of the CPU speed.
test.beforeEach(async ({ page }) => {
  const rate = Number(process.env.ROUTER_PROOF_CPU_SLOWDOWN || 1);
  if (rate > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  }
});

const entry = (page: Page) =>
  page.evaluate(() => {
    const s = window.history.state as {
      __NA?: boolean;
      __PRIVATE_NEXTJS_INTERNALS_TREE?: unknown;
    } | null;
    return { router: s?.__NA === true, tree: s?.__PRIVATE_NEXTJS_INTERNALS_TREE != null };
  });

test.describe('storefront reset page (the real emailed-token.ts under the real router)', () => {
  for (const link of [`#token=${TOKEN}`, `?token=${TOKEN}`]) {
    test(`link ${link.slice(0, 7)}: Back, Forward and a refresh keep the address clean`, async ({
      page,
    }) => {
      await page.goto(`${FIXTURE}/en/auth/reset-password${link}`.replace('/en/auth', '/auth'));
      await expect(page.getByTestId('token')).toHaveText(TOKEN);
      // 1. the bar is clean, and Next's own entry is still in it (Back / Forward need it)
      expect(page.url()).not.toContain(TOKEN);
      expect(await entry(page)).toEqual({ router: true, tree: true });
      // 2. the router adopted the clean address: a refresh does not write the token back
      await page.getByRole('button', { name: 'refresh' }).click();
      await page.waitForTimeout(800);
      expect(page.url()).not.toContain(TOKEN);
      await expect(page.getByTestId('router-path')).toHaveText('/auth/reset-password');
      // 3. leave by a link, press Back: the reset page comes back (Next ignores a null-state entry, so it would not)
      await page.getByRole('link', { name: 'go elsewhere' }).click();
      await expect(page).toHaveURL(/\/other$/);
      await page.goBack();
      await expect(page).toHaveURL(/\/auth\/reset-password$/);
      await expect(page.getByTestId('router-path')).toHaveText('/auth/reset-password');
      await page.goForward();
      await expect(page).toHaveURL(/\/other$/);
    });
  }
});

test.describe('admin emailed pages (the real admin app)', () => {
  test('a purged language cookie is restored on the reset page, in view, and the code stays out of the address bar', async ({
    page,
    context,
  }) => {
    await context.addInitScript(() => {
      // the cookie was purged (Safari ITP) but the saved choice survives: the opposite of the server's default language
      if (!window.localStorage.getItem('admin-lang'))
        window.localStorage.setItem('admin-lang', 'en');
    });
    await page.goto(`${ADMIN}/reset-password?email=a%40b.co#code=123456`);
    // the page cleans its address once it is hydrated (the server HTML shows the form earlier)
    await page.waitForURL(u => !u.href.includes('123456'), { timeout: 60_000 });
    await expect(page.locator('html')).toHaveAttribute('lang', 'en', { timeout: 30_000 });
    expect(page.url()).not.toContain('123456');
    expect(page.url()).not.toContain('email=');
    expect(await entry(page)).toEqual({ router: true, tree: true });
    // the page still holds its link: the form is on screen (an «invalid link» notice would have no password field)
    await expect(page.locator('input[type="password"]').first()).toBeVisible();
  });
});

test.describe('admin language switch on a live link (the real admin app)', () => {
  test('pressing the switch re-renders the page in the other language in place: the link still works, nothing reloads', async ({
    page,
  }) => {
    await page.goto(`${ADMIN}/reset-password?email=a%40b.co#code=123456`);
    // the page cleans its address once it is hydrated (the server HTML shows the form earlier)
    await page.waitForURL(u => !u.href.includes('123456'), { timeout: 60_000 });
    const before = await page.locator('html').getAttribute('lang');
    await expect(page.locator('input[type="password"]').first()).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { __stayed: boolean }).__stayed = true; // a reload would drop it
    });
    await page.getByTestId('language-toggle').click();
    await expect(page.locator('html')).not.toHaveAttribute('lang', before ?? '', {
      timeout: 30_000,
    });
    expect(await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed)).toBe(
      true
    );
    expect(page.url()).not.toContain('123456');
    await expect(page.locator('input[type="password"]').first()).toBeVisible();
  });
});

test.describe('the history entry keeps nothing of the mailed address (Next stores the rendered query in it)', () => {
  const state = (page: Page) => page.evaluate(() => JSON.stringify(window.history.state));

  /**
   * The entry must BECOME clean within 1.5 s (`replaceAddressBar` sweeps until about 1 s, as the router writes its entry once
   * more while it settles), and then STAY clean: it is read again after one more second. A longer wait alone would hide a late
   * write; an entry that is still dirty after 1.5 s is a leak or a very slow machine.
   */
  async function becomesAndStaysClean(page: Page, leaks: string[]) {
    const dirty = async () => {
      const s = await state(page);
      return leaks.filter(l => s.includes(l));
    };
    await expect.poll(dirty, { timeout: 1500, intervals: [25, 50, 100] }).toEqual([]);
    await page.waitForTimeout(1000);
    expect(await dirty()).toEqual([]);
  }

  test('admin reset page: the address, the email and the code are in no part of history.state', async ({
    page,
  }) => {
    await page.goto(`${ADMIN}/reset-password?email=owner%40shop.test#code=123456`);
    await page.waitForURL(u => !u.href.includes('123456'), { timeout: 60_000 });
    await expect(page.locator('input[type="password"]').first()).toBeVisible();
    const leaks = ['123456', 'owner', 'shop.test'];
    await becomesAndStaysClean(page, leaks);
    // a router refresh (the language switch does one while a link is live) must not bring the address back either
    const before = await page.locator('html').getAttribute('lang');
    await page.getByTestId('language-toggle').click();
    // the switch has happened (and its router refresh with it) before the entry is read
    await expect(page.locator('html')).not.toHaveAttribute('lang', before ?? '', {
      timeout: 30_000,
    });
    await becomesAndStaysClean(page, leaks);
    expect(page.url()).not.toContain('owner');
  });

  test('storefront reset page, legacy ?token= link: no part of the token in history.state, after a refresh and after Back', async ({
    page,
  }) => {
    await page.goto(`${FIXTURE}/auth/reset-password?token=${TOKEN}&utm_source=mail`);
    await expect(page.getByTestId('token')).toHaveText(TOKEN);
    await becomesAndStaysClean(page, [TOKEN]);
    await page.getByRole('button', { name: 'refresh' }).click();
    await becomesAndStaysClean(page, [TOKEN]);
    await page.getByRole('link', { name: 'go elsewhere' }).click();
    await expect(page).toHaveURL(/\/other$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/auth\/reset-password\?utm_source=mail$/);
    await becomesAndStaysClean(page, [TOKEN]);
    expect(page.url()).not.toContain(TOKEN);
  });

  for (const route of ['reset-password', 'verify-email']) {
    test(`storefront ${route}: a second link opened in the same tab is taken, the address stays clean, and so does the history entry`, async ({
      page,
    }) => {
      const SECOND = 's1~' + 'cd'.repeat(32);
      await page.goto(`${FIXTURE}/auth/${route}#token=${TOKEN}`);
      await expect(page.getByTestId('token')).toHaveText(TOKEN);
      await becomesAndStaysClean(page, [TOKEN]);
      await page.evaluate(() => {
        (window as unknown as { __stayed: boolean }).__stayed = true; // a page load would drop it
      });
      // the shopper pastes the second mailed link into the SAME tab: only the fragment differs, so the browser does not load a page
      await page.goto(`${FIXTURE}/auth/${route}#token=${SECOND}`);
      await expect(page.getByTestId('token')).toHaveText(SECOND);
      expect(
        await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed)
      ).toBe(true);
      await becomesAndStaysClean(page, [TOKEN, SECOND]);
      expect(page.url()).not.toContain(SECOND);
      expect(page.url()).not.toContain('#');
      await page.getByRole('button', { name: 'refresh' }).click();
      await becomesAndStaysClean(page, [TOKEN, SECOND]);
      expect(page.url()).not.toContain(SECOND);
      await page.getByRole('link', { name: 'go elsewhere' }).click();
      await expect(page).toHaveURL(/\/other$/);
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`/auth/${route}$`));
      await becomesAndStaysClean(page, [TOKEN, SECOND]);
    });
  }
});
