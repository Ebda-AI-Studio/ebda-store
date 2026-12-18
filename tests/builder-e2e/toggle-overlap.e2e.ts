import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * No two switches share a hit area (review of #1524, finding 3): the three "show on phone / tablet / desktop" switches in the
 * builder's design panel are stacked rows. Real boxes are measured in Chromium at 390 and 1280: every switch is at least 44 px
 * tall and wide, and no two switch boxes overlap by even one pixel.
 */
const API = `http://localhost:${process.env.MOCK_API_PORT || 4510}/api/v1`;
const STORE_ID = '0a0b0c0d-0000-4000-8000-00000000e2e0';
const CANVAS_ORIGIN = 'https://e2e-store.ebda.app';
const FAKE_CANVAS = readFileSync(join(__dirname, 'fake-canvas.html'), 'utf8');

test.beforeEach(() => {
  const n = test.info().project.name;
  test.skip(!(n.endsWith('-390') || n.endsWith('-1280')), 'measured at 390 and 1280 only');
});

test('builder design panel: stacked switches are 44 px and never overlap', async ({ page }) => {
  const lang = test.info().project.name.startsWith('ar') ? 'ar' : 'en';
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
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  const narrow = (page.viewportSize()?.width ?? 1280) < 1024;
  if (narrow && !(await page.getByTestId('tree-group-template').isVisible()))
    await page
      .getByRole('button', { name: lang === 'ar' ? 'الهيكل' : 'Structure' })
      .first()
      .click();
  await page.getByTestId('tree-select-categories').click();
  if (!(await page.getByTestId('settings-panel').isVisible())) {
    const name = lang === 'ar' ? 'الإعدادات' : 'Settings';
    const open = narrow
      ? page.getByRole('button', { name }).first()
      : page.getByRole('button', {
          name: lang === 'ar' ? 'افتح لوحة الإعدادات' : 'Open settings panel',
        });
    await open.click({ timeout: 3_000 }).catch(() => undefined);
  }
  await expect(page.getByTestId('settings-panel')).toBeVisible();
  await page.locator('#settings-mode-design').click();
  const switches = page.getByRole('switch');
  await expect
    .poll(() => switches.count(), 'the panel shows the visibility switches')
    .toBeGreaterThanOrEqual(3);

  const boxes = await switches.evaluateAll(els =>
    els
      .map(e => e.getBoundingClientRect())
      .filter(r => r.width > 0 && r.height > 0)
      .map(r => ({ x: r.x, y: r.y, w: r.width, h: r.height }))
  );
  expect(boxes.length).toBeGreaterThanOrEqual(3);
  for (const b of boxes) {
    expect(b.h, 'switch height').toBeGreaterThanOrEqual(44);
    expect(b.w, 'switch width').toBeGreaterThanOrEqual(44);
  }
  const overlaps: string[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const ow = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oh = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ow > 0.5 && oh > 0.5)
        overlaps.push(`#${i} and #${j} overlap ${ow.toFixed(1)}x${oh.toFixed(1)} px`);
    }
  }
  expect(overlaps, 'switch hit areas that overlap').toEqual([]);
});
