import { test, expect, type Page } from '@playwright/test';
import { EGYPT_GOVERNORATES, REGION } from '@ebda/shared';

/**
 * Fee boxes on /shipping show a whole number ("5000.00", "1250.00") and no two controls overlap, measured in a real browser
 * (jsdom has no layout): #1524 meant to fix the first and it was still cut off in Arabic at 606 px. Made-up data, one run per
 * language, each case sets its own width.
 */
const STORE = '0a0b0c0d-0000-4000-8000-00000000e2e0';
const S = `/stores/${STORE}`;

const gov = EGYPT_GOVERNORATES[0]!;
const rate = (i: number, fee: number) => ({
  id: `r${i}`,
  country: REGION.countryName.en,
  countryAr: REGION.countryName.ar,
  governorate: gov.en,
  governorateAr: gov.ar,
  area: gov.areas[i]!.en,
  areaAr: gov.areas[i]!.ar,
  deliveryFee: fee,
  freeShippingThreshold: 500000,
  isActive: true,
  position: i,
});
const fixtures: Record<string, unknown> = {
  '/shipping/area-rates': { rates: [rate(0, 125000), rate(1, 500000)] },
};

async function open(page: Page, path: string, width: number) {
  const lang = test.info().project.metadata.locale as string;
  const baseURL = test.info().project.use.baseURL!;
  await page.setViewportSize({ width, height: 900 });
  await page.context().addCookies([{ name: 'admin-lang', value: lang, url: baseURL }]);
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e'));
  const headers = {
    'Access-Control-Allow-Origin': baseURL,
    'Access-Control-Allow-Credentials': 'true',
  };
  await page.route(new RegExp(`/api/v1/((admin/)?stores/${STORE}/)`), r => {
    if (r.request().method() !== 'GET') return r.fallback();
    const at = new URL(r.request().url()).pathname.split(STORE)[1]!;
    const data = fixtures[at];
    return r.fulfill({
      status: data ? 200 : 404,
      contentType: 'application/json',
      headers,
      body: JSON.stringify(
        data
          ? { success: true, data }
          : { success: false, error: { code: 'NOT_FOUND', message: 'no fixture' } }
      ),
    });
  });
  await page.goto(path);
  await expect(page.locator('main').first()).toBeVisible({ timeout: 60_000 });
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
}

/** Number boxes whose content is wider than the box (the first or last digit is cut off). */
const cutOffBoxes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLInputElement>('main input[type=number]')]
      .filter(e => e.getBoundingClientRect().width > 0 && e.value !== '')
      .map(e => ({ value: e.value, scroll: e.scrollWidth, client: e.clientWidth }))
      .filter(b => b.scroll > b.client)
  );

/** Pairs of visible controls whose boxes cross each other (a control inside another one does not count). */
const overlaps = (page: Page) =>
  page.evaluate(() => {
    const els = [
      ...document.querySelectorAll<HTMLElement>(
        'main button, main input, main select, main textarea, main a[href], main [role=switch]'
      ),
    ].filter(e => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return (
        r.width > 2 &&
        r.height > 2 &&
        s.visibility !== 'hidden' &&
        s.display !== 'none' &&
        e.checkVisibility({ contentVisibilityAuto: true }) && // not inside a closed <details>
        !e.closest('header, nav, aside, [class*=sticky], [class*=fixed]') // chrome that floats over the page by design
      );
    });
    const name = (e: HTMLElement) => {
      const r = e.getBoundingClientRect();
      return `${e.tagName.toLowerCase()}[${e.getAttribute('aria-label') ?? e.textContent?.trim().slice(0, 24) ?? ''}] ${e.className.toString().slice(0, 60)} @${r.left.toFixed(0)},${r.top.toFixed(0)} ${r.width.toFixed(0)}x${r.height.toFixed(0)}`;
    };
    const out: string[] = [];
    for (let i = 0; i < els.length; i++)
      for (let j = i + 1; j < els.length; j++) {
        const a = els[i]!;
        const b = els[j]!;
        if (a.contains(b) || b.contains(a)) continue;
        const p = a.getBoundingClientRect();
        const q = b.getBoundingClientRect();
        const w = Math.min(p.right, q.right) - Math.max(p.left, q.left);
        const h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
        if (w > 1 && h > 1) out.push(`${name(a)} x ${name(b)} (${w.toFixed(0)}x${h.toFixed(0)})`);
      }
    return out;
  });

test.beforeEach(() => {
  // widths are set by each case, so one project per language is enough
  test.skip(!test.info().project.name.endsWith('-1280'), 'sets its own widths');
});

for (const width of [390, 606, 1280]) {
  test(`shipping fee boxes at ${width}px: 1250.00 and 5000.00 are whole, no controls overlap`, async ({
    page,
  }) => {
    await open(page, `${S}/shipping`, width);
    // the stored rates sit in the first governorate: open it, its boxes then have a size
    const lang = test.info().project.metadata.locale as string;
    await page
      .locator('main button[data-ui=row]')
      .filter({ hasText: lang === 'ar' ? gov.ar : gov.en })
      .first()
      .click({ timeout: 60_000 });
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLInputElement>('main input[type=number]')].some(
          e => e.value === '5000.00'
        ),
      undefined,
      { timeout: 30_000 }
    );
    const values = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLInputElement>('main input[type=number]')].map(e => e.value)
    );
    expect(values, 'the two stored fees are in the boxes').toEqual(
      expect.arrayContaining(['1250.00', '5000.00'])
    );
    expect(await cutOffBoxes(page), 'a box shows less than its number').toEqual([]);
    expect(await overlaps(page), 'two controls cross').toEqual([]);
    // the "apply one price to all" card opened too
    await page.locator('main details > summary').first().click();
    await expect(page.locator('main details[open]').first()).toBeVisible();
    expect(await overlaps(page), 'two controls cross with the apply-to-all card open').toEqual([]);
    expect(await cutOffBoxes(page), 'a box shows less than its number (card open)').toEqual([]);
  });
}

for (const width of [390, 606, 1280]) {
  test(`shipping first run and add-location forms at ${width}px: no cut-off boxes, no crossing controls`, async ({
    page,
  }) => {
    const lang = test.info().project.metadata.locale as string;
    fixtures['/shipping/area-rates'] = { rates: [] }; // nothing priced yet: the one-price card
    try {
      await open(page, `${S}/shipping`, width);
      await expect(page.getByPlaceholder(/./).first()).toBeVisible({ timeout: 60_000 });
      await page.waitForFunction(
        () => document.querySelectorAll('main input[type=number]').length > 0,
        undefined,
        {
          timeout: 60_000,
        }
      );
      for (const input of await page.locator('main input[type=number]:visible:not([max])').all()) {
        if (await input.isEditable()) await input.fill('5000.00').catch(() => undefined);
      }
      expect(await cutOffBoxes(page), 'first run: a box shows less than its number').toEqual([]);
      expect(await overlaps(page), 'first run: two controls cross').toEqual([]);
      await page
        .getByRole('button', { name: lang === 'ar' ? 'إضافة موقع مخصص' : 'Add custom location' })
        .click();
      for (const input of await page.locator('main input[type=number]:visible:not([max])').all()) {
        await input.fill('1250.00').catch(() => undefined);
      }
      expect(await cutOffBoxes(page), 'add location: a box shows less than its number').toEqual([]);
      expect(await overlaps(page), 'add location: two controls cross').toEqual([]);
    } finally {
      fixtures['/shipping/area-rates'] = { rates: [rate(0, 125000), rate(1, 500000)] };
    }
  });
}
