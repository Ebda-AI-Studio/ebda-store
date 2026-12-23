// HAND-RUN ONLY, CI skips it (playwright.marketing.config.ts): run by whoever changes the home story, before asking for review.
/**
 * The home story (id=story on / and /en/), Ruling STORY-PLAYS-1: the store comes together in a phone, one complete screen per step. It plays by
 * itself while the phone is in view, stands still when it is not (or the tab is in the background), ends on step 4 and never repeats; choosing a
 * step stops it there. A screen that is not its turn is visibility:hidden. No pin and no scroll maths. Reduced motion and no JS get the finished store.
 * On-demand audit (not in CI): timing is machine-dependent, so a noisy machine gets two retries.
 */
import { test, expect, type Page } from '@playwright/test';

test.describe.configure({ retries: 2 });

const SIZES = [
  { w: 1280, h: 800 },
  { w: 1440, h: 900 },
  { w: 390, h: 844 },
];
const HOME = ['/', '/en/'];

/** Scroll so the whole phone is in view (the player waits for it). */
async function toStory(page: Page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => {
    const stage = document.querySelector('.story-stage')!;
    window.scrollTo({
      top: stage.getBoundingClientRect().top + scrollY - 120,
      behavior: 'instant',
    });
  });
}

/** The step whose screen is on now, and a check that it is the only visible one and fills the phone's screen. */
async function screens(page: Page) {
  return page.evaluate(() => {
    // the hero has its own phone screen: take the story's
    const screen = document.querySelector('.story-stage .story-screen')!.getBoundingClientRect();
    const layers = [...document.querySelectorAll<HTMLElement>('.story-layer')];
    return layers.map(l => {
      const r = l.getBoundingClientRect();
      return {
        f: Number(l.dataset.f),
        at: l.dataset.at,
        visible: getComputedStyle(l).visibility === 'visible',
        full:
          Math.abs(r.width - screen.width) < 1.5 &&
          Math.abs(r.height - screen.height) < 1.5 &&
          Math.abs(r.top - screen.top) < 1.5,
      };
    });
  });
}

for (const path of HOME)
  for (const { w, h } of SIZES) {
    test(`story ${path} ${w}px: plays 1 to 4 by itself, every step is a full screen and the others are hidden, CLS 0, no sideways scroll`, async ({
      browser,
    }) => {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', e => errors.push(String(e)));
      await page.addInitScript(() => {
        const win = window as unknown as Record<string, number[][]>;
        win.__cls = [];
        (win as unknown as Record<string, string[]>).__clsWho = [];
        new PerformanceObserver(l =>
          l.getEntries().forEach(e => {
            const ls = e as unknown as { hadRecentInput: boolean; value: number };
            if (!ls.hadRecentInput) {
              win.__cls!.push([e.startTime, ls.value]);
              // name the elements that moved, so a failure says which one
              const src =
                (
                  e as unknown as {
                    sources?: { node?: Element; previousRect: DOMRect; currentRect: DOMRect }[];
                  }
                ).sources ?? [];
              (win as unknown as Record<string, string[]>).__clsWho.push(
                `${Math.round(e.startTime)}ms ${ls.value.toFixed(4)} ` +
                  src
                    .map(
                      x =>
                        `${x.node?.tagName}.${(x.node as HTMLElement)?.className} ` +
                        `y ${Math.round(x.previousRect.y)}->${Math.round(x.currentRect.y)} ` +
                        `h ${Math.round(x.previousRect.height)}->${Math.round(x.currentRect.height)} ` +
                        `at ${(x.node?.closest('[data-f]') as HTMLElement | null)?.dataset.f ?? (x.node?.textContent ?? '').trim().slice(0, 30)}`
                    )
                    .join(' | ')
              );
            }
          })
        ).observe({ type: 'layout-shift', buffered: true });
      });
      await page.goto(path, { waitUntil: 'load' });
      await page.waitForTimeout(1500);
      await toStory(page);
      const t0 = await page.evaluate(() => performance.now());
      for (const n of [1, 2, 3, 4]) {
        await page.waitForSelector(`.story-layer[data-f="${n}"][data-at="now"]`, {
          timeout: 20000,
          state: 'attached',
        });
        // a slide over the last one ends within 0.6 s; then only this screen is visible
        await page.waitForFunction(
          k =>
            [...document.querySelectorAll<HTMLElement>('.story-layer')].every(
              l => (Number(l.dataset.f) === k) === (getComputedStyle(l).visibility === 'visible')
            ),
          n,
          { timeout: 3000 }
        );
        const s = await screens(page);
        expect(
          s.filter(x => x.visible).map(x => x.f),
          `step ${n}`
        ).toEqual([n]);
        expect(s.find(x => x.f === n)!.full, `step ${n} fills the phone's screen`).toBe(true);
        if (n === 1) {
          // step 1 is the setup's first screen, never a white nothing
          const setup = await page.evaluate(() => {
            const el = document.querySelector<HTMLElement>('.story-setup')!;
            return {
              text: el.innerText.trim().length,
              shown: getComputedStyle(el).visibility === 'visible',
            };
          });
          expect(setup.shown).toBe(true);
          expect(setup.text).toBeGreaterThan(20);
        }
      }
      // it ended on step 4 and does not go on or back
      await page.waitForTimeout(2500);
      expect((await screens(page)).filter(x => x.visible).map(x => x.f)).toEqual([4]);
      const r = await page.evaluate(t0 => {
        const win = window as unknown as Record<string, number[][]>;
        return {
          cls: win.__cls!.filter(x => x[0] >= t0).reduce((n, x) => n + x[1], 0),
          who: (window as unknown as Record<string, string[]>).__clsWho,
          sideways: document.documentElement.scrollWidth - innerWidth,
        };
      }, t0);
      expect(r.cls, r.who.join('\n')).toBe(0);
      expect(r.sideways).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
      await ctx.close();
    });
  }

test('story: while the notifications play, none is ever half see-through and the incoming one is covering, not fading', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  await toStory(page);
  await page.waitForSelector('.story-layer[data-f="4"][data-at="now"]', {
    timeout: 20000,
    state: 'attached',
  });
  const seen = await page.evaluate(
    () =>
      new Promise<{ half: number; samples: number; shown: number }>(done => {
        const t0 = performance.now();
        let half = 0;
        let samples = 0;
        let maxShown = 0;
        const tick = () => {
          const li = [...document.querySelectorAll<HTMLElement>('.story-notices > li')];
          samples++;
          for (const el of li) {
            const o = Number(getComputedStyle(el).opacity);
            if (o > 0.001 && o < 0.999) half++;
          }
          // a notice at rest (no movement left) and not hidden: at most one at a time
          maxShown = Math.max(
            maxShown,
            li.filter(
              el =>
                Number(getComputedStyle(el).opacity) > 0.5 &&
                new DOMMatrix(getComputedStyle(el).transform).m42 === 0
            ).length
          );
          if (performance.now() - t0 < 11000) requestAnimationFrame(tick);
          else done({ half, samples, shown: maxShown });
        };
        requestAnimationFrame(tick);
      })
  );
  expect(seen.samples).toBeGreaterThan(100);
  expect(seen.half).toBeLessThanOrEqual(2); // the one frame where the old one is dropped behind the new one
  expect(seen.shown).toBeLessThanOrEqual(2);
});

test('story: choosing a step stops it there, and the keyboard can choose', async ({ page }) => {
  await page.goto('/', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  await toStory(page);
  const buttons = page.locator('.story-steps button');
  await expect(buttons).toHaveCount(4);
  await buttons.nth(1).focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('.story-layer[data-f="2"][data-at="now"]', { state: 'attached' });
  await page.waitForTimeout(6500); // longer than any step holds
  expect((await screens(page)).filter(x => x.visible).map(x => x.f)).toEqual([2]);
  await expect(buttons.nth(1)).toHaveAttribute('aria-current', 'step');
});

test('story: a background tab stands still and goes on when it is shown again', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  await toStory(page);
  const hide = (hidden: boolean) =>
    page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await page.waitForSelector('.story-layer[data-f="1"][data-at="now"]', { state: 'attached' });
  await hide(true);
  await page.waitForTimeout(7000); // longer than step 1 holds
  expect((await screens(page)).find(x => x.at === 'now')!.f).toBe(1);
  await hide(false);
  await page.waitForSelector('.story-layer[data-f="2"][data-at="now"]', {
    timeout: 10000,
    state: 'attached',
  });
});

test('story: reduced motion shows the finished store in normal flow, still', async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    reducedMotion: 'reduce',
    viewport: { width: 1280, height: 800 },
  });
  const page = await ctx.newPage();
  await page.goto('/', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  const s = await page.evaluate(() => {
    const el = document.getElementById('story')!;
    return {
      h: el.offsetHeight,
      vh: innerHeight,
      pinned: getComputedStyle(el.querySelector('.story-stage')!).position === 'sticky',
      at: [...el.querySelectorAll<HTMLElement>('.story-layer')]
        .filter(l => getComputedStyle(l).visibility === 'visible')
        .map(l => l.dataset.f),
      notices: [...el.querySelectorAll<HTMLElement>('.story-notices > li')].map(
        l => getComputedStyle(l).opacity
      ),
      play: el.querySelector('.story-notices')!.getAttribute('data-play'),
    };
  });
  expect(s.at).toEqual(['4']);
  expect(s.pinned).toBe(false);
  expect(s.h).toBeLessThan(s.vh * 2);
  expect(s.play).toBeNull();
  expect(s.notices.at(-1)).toBe('1');
  expect(s.notices.slice(0, -1).every(o => o === '0')).toBe(true);
  await ctx.close();
});

test('story: without JavaScript the finished store, no dead scroll', async ({ browser }) => {
  const ctx = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 1280, height: 800 },
  });
  const page = await ctx.newPage();
  await page.goto('/', { waitUntil: 'load' });
  const s = await page.evaluate(() => {
    const el = document.getElementById('story')!;
    return {
      h: el.offsetHeight,
      vh: innerHeight,
      at: [...el.querySelectorAll<HTMLElement>('.story-layer')]
        .filter(l => getComputedStyle(l).visibility === 'visible')
        .map(l => l.dataset.f),
    };
  });
  expect(s.at).toEqual(['4']);
  expect(s.h).toBeLessThan(s.vh * 2);
  await ctx.close();
});
