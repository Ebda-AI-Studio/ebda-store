import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countTapTargets, measureTapTargets, MIN_TAP } from '../tap-targets/measure';

/**
 * Tap-target guard for the visual builder at phone widths (register row 3470 item 17: zoom buttons 34x24 / 53x24 at 500 px):
 * every control must have a MEASURED hit area of at least 44 px (tests/tap-targets/measure.ts). In-memory API, fake canvas.
 */
const API = `http://localhost:${process.env.MOCK_API_PORT || 4510}/api/v1`;
const STORE_ID = '0a0b0c0d-0000-4000-8000-00000000e2e0';
const CANVAS_ORIGIN = 'https://e2e-store.ebda.app';
const FAKE_CANVAS = readFileSync(join(__dirname, 'fake-canvas.html'), 'utf8');

test.beforeEach(() => {
  test.skip(!test.info().project.name.endsWith('-390'), 'sets its own widths: once per language');
});

for (const width of [390, 500, 820]) {
  test(`builder: ${width === 820 ? 'zoom controls' : 'all controls'} are at least ${MIN_TAP} px at ${width}`, async ({
    page,
  }) => {
    const lang = test.info().project.name.startsWith('ar') ? 'ar' : 'en';
    await page.setViewportSize({ width, height: 844 });
    await page.request.post(`${API}/__test/reset`);
    await page
      .context()
      .addCookies([{ name: 'admin-lang', value: lang, url: 'http://localhost:3101' }]);
    await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e'));
    await page.route(`${CANVAS_ORIGIN}/**`, r =>
      r.fulfill({ contentType: 'text/html', body: FAKE_CANVAS })
    );
    await page.goto(`/stores/${STORE_ID}/builder`);
    await expect(page.getByTestId('builder')).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
    if (width !== 820) {
      expect(await countTapTargets(page), 'the builder rendered controls').toBeGreaterThan(3);
      const found = (await measureTapTargets(page, MIN_TAP)).filter(x => !x.exempt);
      expect(
        found.map(x => `${x.label} ${x.hitWidth}x${x.hitHeight} | ${x.path}`),
        `controls under ${MIN_TAP} px in the builder at ${width}`
      ).toEqual([]);
    }

    for (const zoom of ['100', 'fit']) {
      const button = page.getByTestId(`zoom-${zoom}`);
      await expect(button).toBeVisible();
      const box = (await button.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(MIN_TAP);
      expect(box.width).toBeGreaterThanOrEqual(MIN_TAP);
      await expect(button).toHaveAttribute('aria-pressed', 'false');
      await button.click({ position: { x: box.width / 2, y: 4 } });
      await expect(button).toHaveAttribute('aria-pressed', 'true');
    }
  });
}
