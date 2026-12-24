import { test, expect, type Page } from '@playwright/test';

/**
 * The docked cookie bar (`#ebda-consent`, fixed to the bottom edge) must never cover the consent sentence, the submit button or the
 * footer links on the admin auth pages, AT REST (nothing scrolled) and at the bottom of the scroll, in Arabic and English, at 390 and 1440.
 * Design lead 11-30 (PR #1220 fixed it only at the end of the scroll).
 *
 * Runs in the Builder E2E job (ci.yml `builder-e2e`; on a PR when the diff touches apps/admin or packages/shared) with the projects
 * `ar-390`, `en-390`, `ar-1280`, `en-1280`; the `-1280` projects render at 1440 x 900 here, `-820` is skipped.
 *
 * The tracker mounts the bar on /signup only (EBDA_FUNNEL_PATHS); it stays in the DOM on a client-side navigation, so /login,
 * /forgot-password and /reset-password are reached by a client push from /signup (a real shopper path), with the REAL bar.
 */
const PAGES = ['/signup', '/login', '/forgot-password', '/reset-password?token=smoke'] as const;

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function boxOf(page: Page, selector: string): Promise<Box> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`no box for ${selector}`);
  return box;
}

/** The part of `box` the visitor can actually see: clipped by the form column (it scrolls) and by the viewport. */
function visiblePart(box: Box, col: Box, vh: number): Box | null {
  const x1 = Math.max(box.x, col.x);
  const y1 = Math.max(box.y, col.y, 0);
  const x2 = Math.min(box.x + box.width, col.x + col.width);
  const y2 = Math.min(box.y + box.height, col.y + col.height, vh);
  return x2 > x1 && y2 > y1 ? { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } : null;
}

/** Scroll the document and every scrollable ancestor chain of the form to its end. */
async function scrollToBottom(page: Page) {
  await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    for (const el of document.querySelectorAll<HTMLElement>('[data-testid="auth-form-column"]'))
      el.scrollTop = el.scrollHeight;
  });
}

test.describe('cookie bar vs the auth pages', () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name.endsWith('-820'), 'checked at 390 and 1440 only');
  });

  for (const path of PAGES) {
    test(`bar never covers consent or submit: ${path}`, async ({
      page,
      context,
      baseURL,
    }, info) => {
      const lang = info.project.name.startsWith('ar') ? 'ar' : 'en';
      const narrow = info.project.name.endsWith('-390');
      await page.setViewportSize(
        narrow ? { width: 390, height: 844 } : { width: 1440, height: 900 }
      );
      await context.addCookies([{ name: 'admin-lang', value: lang, url: baseURL! }]);
      // a signed-out visitor: the in-memory API would otherwise answer /auth/refresh + /auth/me and /signup would redirect to onboarding
      await page.route(/\/auth\/(me|refresh)(\?|$)/, r =>
        r.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({
            success: false,
            error: { code: 'UNAUTHORIZED', message: 'no session' },
          }),
        })
      );
      await page.goto('/signup', { waitUntil: 'domcontentloaded' });
      // the locale really is the requested one (the cookie is read server-side in i18n/request.ts)
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('#ebda-consent'), 'tracker bar shows on /signup').toBeVisible({
        timeout: 30_000,
      });
      if (path !== '/signup') {
        await page.evaluate(
          p =>
            (window as unknown as { next: { router: { push(u: string): void } } }).next.router.push(
              p
            ),
          path
        );
        await page.waitForURL(`**${path.split('?')[0]}*`);
      }
      await expect(page.locator('main[data-testid="auth-shell"]')).toBeVisible();
      await expect(page.locator('#ebda-consent'), 'bar still shows').toBeVisible();

      await expect(page.locator('h1').first()).toBeVisible();
      await page
        .locator('button[type="submit"]')
        .first()
        .waitFor({ state: 'attached', timeout: 5_000 })
        .catch(() => undefined);
      const hasSubmit = (await page.locator('button[type="submit"]').count()) > 0;
      const targets: string[] = hasSubmit ? ['button[type="submit"]'] : [];
      targets.push('footer nav a:last-of-type');
      if (path === '/signup') targets.push('label[for="signup-legal"]');
      if (path === '/signup') expect(hasSubmit).toBe(true);

      // the bar publishes its height after fonts settle (ResizeObserver): wait for the steady state, then assert
      const settled = async () => {
        await expect
          .poll(
            async () => {
              const b = await boxOf(page, '#ebda-consent');
              const c = await boxOf(page, '[data-testid="auth-form-column"]');
              return c.y + c.height <= b.y;
            },
            { message: 'form column ends above the cookie bar', timeout: 5_000 }
          )
          .toBe(true);
      };
      const check = async (when: string, mustBeHittable: boolean) => {
        await settled();
        const bar = await boxOf(page, '#ebda-consent');
        const vh = page.viewportSize()!.height;
        const col = await boxOf(page, '[data-testid="auth-form-column"]');
        for (const sel of targets) {
          const box = await boxOf(page, sel);
          const seen = visiblePart(box, col, vh);
          expect(
            seen !== null && overlaps(seen, bar),
            `${sel} is under the cookie bar ${when}`
          ).toBe(false);
          // the column itself ends above the bar: nothing of it can ever sit under it
          expect(col.y + col.height, `form column runs under the bar ${when}`).toBeLessThanOrEqual(
            bar.y + 1
          );
          if (mustBeHittable) {
            // inside the visible area (above the bar) -> the hit target at its centre is the element itself, no scrolling done
            const inView = box.y >= 0 && box.y + box.height <= Math.min(vh, bar.y);
            if (inView) {
              const hit = await page.evaluate(
                ([s, x, y]) => {
                  const el = document.querySelector(s as string);
                  const top = document.elementFromPoint(x as number, y as number);
                  return !!el && !!top && (el === top || el.contains(top));
                },
                [sel, box.x + box.width / 2, box.y + box.height / 2] as const
              );
              expect(hit, `${sel} is covered at its centre ${when}`).toBe(true);
            }
          }
        }
        if (mustBeHittable && hasSubmit) {
          const sb = await boxOf(page, 'button[type="submit"]');
          expect(sb.height, 'submit tap height').toBeGreaterThanOrEqual(44);
        }
      };

      // AT REST: nothing scrolled, no scrollIntoView helper
      await check('at rest', true);
      {
        const b = await boxOf(page, '#ebda-consent');
        const c = await boxOf(page, '[data-testid="auth-form-column"]');
        const sb = hasSubmit ? await boxOf(page, 'button[type="submit"]') : null;
        console.log(
          `AT-REST ${info.project.name} ${path.split('?')[0]} barTop=${b.y.toFixed(1)} colBottom=${(c.y + c.height).toFixed(1)} submitBottom=${sb ? (sb.y + sb.height).toFixed(1) : 'n/a'} overlapPx=${Math.max(0, c.y + c.height - b.y).toFixed(1)}`
        );
      }
      // the bar never covers the submit, at any copy length or window height: what the visitor can see of the submit (clipped by the
      // scrolling form column) does not intersect the bar at rest, and once the submit is focused (the browser scrolls it into view
      // inside the column) the whole button sits inside the column, i.e. above the bar.
      if (hasSubmit) {
        const bar = await boxOf(page, '#ebda-consent');
        const col = await boxOf(page, '[data-testid="auth-form-column"]');
        const vh = page.viewportSize()!.height;
        const sbRest = await boxOf(page, 'button[type="submit"]');
        const seen = visiblePart(sbRest, col, vh);
        expect(
          seen !== null && overlaps(seen, bar),
          'the visible part of the submit at rest is not under the bar'
        ).toBe(false);
        await page.locator('button[type="submit"]').first().focus();
        const sb = await boxOf(page, 'button[type="submit"]');
        const cb = await boxOf(page, '[data-testid="auth-form-column"]');
        expect(overlaps(sb, bar), 'the focused submit does not intersect the bar').toBe(false);
        expect(
          sb.y + sb.height,
          'the focused submit ends inside the form column'
        ).toBeLessThanOrEqual(cb.y + cb.height + 0.5);
        await page.evaluate(() => {
          window.scrollTo(0, 0);
          for (const el of document.querySelectorAll<HTMLElement>(
            '[data-testid="auth-form-column"]'
          ))
            el.scrollTop = 0;
        });
      }

      await scrollToBottom(page);
      await check('scrolled to the bottom', true);
      if (hasSubmit) await page.locator('button[type="submit"]').first().click({ trial: true });
      await expect(page.locator('#ebda-consent')).toBeVisible();
    });
  }

  // Row 906: /verify-email uses the setup shell (PublicShell), which scrolled the document under the bar: the sign-in link
  // (Arabic) and the footer links (English) were covered at rest at 390. The shell now ends above the bar and scrolls inside.
  test('bar never covers the setup shell: /verify-email', async ({
    page,
    context,
    baseURL,
  }, info) => {
    const lang = info.project.name.startsWith('ar') ? 'ar' : 'en';
    await page.setViewportSize(
      info.project.name.endsWith('-390')
        ? { width: 390, height: 844 }
        : { width: 1440, height: 900 }
    );
    await context.addCookies([{ name: 'admin-lang', value: lang, url: baseURL! }]);
    await page.route(/\/auth\/(me|refresh)(\?|$)/, r => r.fulfill({ status: 401, body: '{}' }));
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#ebda-consent')).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() =>
      (window as unknown as { next: { router: { push(u: string): void } } }).next.router.push(
        '/verify-email'
      )
    );
    await page.waitForURL('**/verify-email*');
    const shell = '[data-testid="public-shell"]';
    await expect(page.locator(shell)).toBeVisible();
    // at rest and at the end of the scroll the whole shell, and so everything seen in it, ends above the bar
    for (const end of [false, true]) {
      if (end) await page.locator(shell).evaluate(el => (el.scrollTop = el.scrollHeight));
      await expect
        .poll(async () => {
          const bar = await boxOf(page, '#ebda-consent');
          const s = await boxOf(page, shell);
          return s.y + s.height <= bar.y + 1;
        })
        .toBe(true);
    }
    const bar = await boxOf(page, '#ebda-consent');
    const link = await boxOf(page, `${shell} footer nav a:last-of-type`);
    expect(overlaps(link, bar), 'the last footer link is under the cookie bar').toBe(false);
  });

  test('default placement is unchanged on other hosts: the bar is fixed to the bottom edge', async ({
    page,
  }, info) => {
    test.skip(!info.project.name.endsWith('-390'), 'one size is enough');
    await page.goto('/signup', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#ebda-consent')).toBeVisible({ timeout: 30_000 });
    const pos = await page.locator('#ebda-consent').evaluate(e => getComputedStyle(e).position);
    expect(pos).toBe('fixed');
    for (const b of await page.locator('#ebda-consent button').all()) {
      const box = await b.boundingBox();
      if (box && box.width > 60) expect(box.height).toBeGreaterThanOrEqual(44);
    }
  });
});
