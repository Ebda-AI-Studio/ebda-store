import { test, expect, type Page, type FrameLocator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * One-click theme choice on a store with no pending theme (the state after every publish): preset, Undo, Redo (#1524 review).
 * The canvas must be handed the document each time: with the preset's colours, then WITHOUT any pending theme (the real canvas
 * then repaints the committed theme: apps/web/src/contexts/PreviewThemeOverride.undo.test.tsx on the real StoreProvider),
 * then with the colours again. This fake canvas only records the document it is sent; it does not paint.
 */
const API = `http://localhost:${process.env.MOCK_API_PORT || 4510}/api/v1`;
const STORE_ID = '0a0b0c0d-0000-4000-8000-00000000e2e0';
const CANVAS_ORIGIN = 'https://e2e-store.ebda.app';
const FAKE_CANVAS = readFileSync(join(__dirname, 'fake-canvas.html'), 'utf8');

const canvas = (page: Page): FrameLocator => page.frameLocator('[data-testid="builder-canvas"]');
const lang = () => (test.info().project.name.startsWith('ar') ? 'ar' : 'en');
const narrow = (page: Page) => (page.viewportSize()?.width ?? 1280) < 1024;

test.beforeEach(() => {
  const n = test.info().project.name;
  test.skip(!(n.endsWith('-390') || n.endsWith('-1280')), 'measured at 390 and 1280 only');
});

// [draft save answered after ms, a read inside the canvas takes ms]: the plain run, and two where the planned reload falls INSIDE a read.
const CASES: Array<[number, number]> = [
  [0, 0],
  [300, 700],
  [1200, 700],
];
for (const [saveDelayMs, readMs] of CASES)
  test(`preset, Undo, Redo: the canvas gets the colours, then no pending theme, then the colours again (draft save answered after ${saveDelayMs} ms, a read takes ${readMs} ms)`, async ({
    page,
  }) => {
    await page.request.post(`${API}/__test/reset`); // no pending theme: the state after a publish
    if (saveDelayMs > 0)
      await page.route(/\/draft(\?.*)?$/, async route => {
        if (route.request().method() !== 'PUT') return route.fallback();
        await new Promise(r => setTimeout(r, saveDelayMs));
        return route.fallback();
      });
    await page
      .context()
      .addCookies([{ name: 'admin-lang', value: lang(), url: 'http://localhost:3101' }]);
    await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e'));
    await page.route(`${CANVAS_ORIGIN}/**`, r =>
      r.fulfill({ contentType: 'text/html', body: FAKE_CANVAS })
    );
    await page.goto(`/stores/${STORE_ID}/builder`);
    await expect(page.getByTestId('builder')).toBeVisible({ timeout: 60_000 });
    await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });

    const themeOfCanvas = () =>
      canvas(page)
        .locator('body')
        .evaluate(
          // `ms`: how long the read takes inside the canvas (a loaded machine); the document is read at the END of it
          (_body, ms: number) =>
            new Promise<Record<string, unknown>>(resolve =>
              setTimeout(
                () =>
                  resolve(
                    (window as unknown as { __doc?: { theme?: Record<string, unknown> } }).__doc
                      ?.theme ?? {}
                  ),
                ms
              )
            ),
          readMs
        );
    // the frame element exists before its document has loaded: wait until the skeleton is gone
    await expect(page.getByTestId('canvas-skeleton')).toHaveCount(0);
    expect(Object.keys(await themeOfCanvas())).toEqual([]);

    if (narrow(page))
      await page
        .getByRole('button', { name: lang() === 'ar' ? 'الهيكل' : 'Structure' })
        .first()
        .click();
    await page.getByRole('tablist').first().getByRole('tab').nth(1).click(); // the theme tab
    await expect(page.getByTestId('theme-settings')).toBeVisible();

    await page.getByTestId('preset-night-gold').click();
    // A preset replaces the whole document, so the first draft save is followed by a PLANNED reload of the canvas (useBuilderDocument
    // bumps dataEpoch; the iframe is rebuilt: `_preview=1` becomes `_preview=2`, a moment after the save is answered). A read that
    // is under way when the old frame goes fails with "Frame was detached" and expect.poll does not retry a throw: so wait for the
    // reload first, then for the NEW frame to have received its document. A canvas that never comes back still fails here (the
    // waits are bounded), and nothing is swallowed.
    await expect(page.getByTestId('builder-canvas')).toHaveAttribute('src', /[?&]_preview=2(&|$)/);
    // the new frame's element exists before its document has loaded: wait until the skeleton is gone again
    await expect(page.getByTestId('canvas-skeleton')).toHaveCount(0);
    await expect
      .poll(async () => Object.keys(await themeOfCanvas()).length, { timeout: 30_000 })
      .toBeGreaterThan(0);
    const painted = await themeOfCanvas();
    // a mark in this frame's own window: a reload of any kind (a new `_preview`, or a `_retry` that keeps `_preview=2`) drops it
    await canvas(page)
      .locator('body')
      .evaluate(() => {
        (window as unknown as { __sameFrame?: boolean }).__sameFrame = true;
      });

    // Undo and Redo only change the history: they never ask for a reload, so the canvas stays on this frame for both. A planned
    // reload is asked for in the same update that marks the draft save done (useBuilderDocument: `setSaveState('saved')` and
    // `setDataEpoch`), and BuilderEditor turns the epoch into a new frame src in the effect after that render. So once the save
    // is answered, the status reads saved and two frames have painted, a planned reload has already changed the frame: no fixed wait.
    const draftSaved = () =>
      page.waitForResponse(r => r.request().method() === 'PUT' && /\/draft(\?|$)/.test(r.url()));
    const afterTheSave = async (saved: Promise<unknown>) => {
      await saved;
      await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
      await page.evaluate(
        () =>
          new Promise<void>(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
    };
    const stillOnTheSameFrame = async () => {
      await expect(page.getByTestId('builder-canvas')).toHaveAttribute(
        'src',
        /[?&]_preview=2(&|$)/
      );
      expect(
        await canvas(page)
          .locator('body')
          .evaluate(() => (window as unknown as { __sameFrame?: boolean }).__sameFrame === true)
      ).toBe(true);
    };

    let saved = draftSaved();
    await page.getByTestId('undo').click();
    await expect.poll(async () => Object.keys(await themeOfCanvas())).toEqual([]);
    await afterTheSave(saved);
    await stillOnTheSameFrame();

    saved = draftSaved();
    await page.getByTestId('redo').click();
    await expect.poll(themeOfCanvas).toEqual(painted);
    await afterTheSave(saved);
    await stillOnTheSameFrame();
  });
