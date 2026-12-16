#!/usr/bin/env node
/**
 * Look previews for the setup look choice (row 3417): real captures of the live demo stores, one per look and
 * language, written to apps/admin/public/looks/:
 *
 *   <lookId>.en.webp          360 px wide card thumbnail in English (the Arabic one is `<lookId>.webp`, look-thumbs.mjs)
 *   large/<lookId>.<ar|en>.webp   780 px wide (2x of a 390 px phone) preview opened from the card
 *
 * Same capture as apps/marketing/scripts/looks/live-shots.mjs (390x844 @2x, reduced motion, demo bar and cookie banner
 * hidden by a display rule, nothing clicked), cropped to the card's 4/5 first screen (390x488 CSS px).
 *
 *   node apps/admin/scripts/look-thumbs-live.mjs [template,...]     (default all five; DEMO_APEX=<store zone host> is required)
 *
 * Needs Google Chrome and the repo's Playwright + sharp (root devDependencies) and the network.
 */
// (DEMO_APEX is required: the demo stores' apex, the store zone host.)
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

// Template -> demo store host label and look ids; keep in step with DEMO_STORES in apps/marketing/src/lib/site.ts.
const STORES = {
  qamar: { host: 'storedemo', looks: ['atelier', 'lookbook', 'vitrine'] },
  souq: { host: 'storedemo-souq', looks: ['catalogue', 'night', 'showroom'] },
  jasmine: { host: 'storedemo-jasmine', looks: ['apothecary', 'bloom', 'clinic'] },
  lamma: { host: 'storedemo-lamma', looks: ['table', 'notebook', 'market'] },
  dahab: { host: 'storedemo-dahab', looks: ['worn', 'workshop', 'giftbox'] },
};
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '../public/looks');
mkdirSync(join(out, 'large'), { recursive: true });
const only = process.argv[2] ? process.argv[2].split(',') : Object.keys(STORES);
// DEMO_APEX is the store zone host (BRAND.hosts.storeZone, the ONE setting, so it is not spelled here); the language
// cookie is set for the host the page ends on.
const apex = process.env.DEMO_APEX;
if (!apex) throw new Error('Set DEMO_APEX to the store zone host (BRAND.hosts.storeZone).');
const HIDE =
  '[data-demo-look-bar], [aria-labelledby="cookie-banner-title"] { display: none !important; }';
const W = 780; // 390 CSS px at 2x
const H = 976; // 4/5 of the width, the card's aspect ratio

const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const tpl of only) {
    const { host, looks } = STORES[tpl];
    const base = `https://${host}.${apex}`;
    for (const lang of ['ar', 'en']) {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        locale: lang === 'ar' ? 'ar-EG' : 'en-US',
        reducedMotion: 'reduce',
      });
      await ctx.addCookies([{ name: 'ebda-language', value: lang, url: base }]);
      for (const look of looks) {
        const page = await ctx.newPage();
        await page.goto(`${base}/?look=${tpl}.${look}`, { waitUntil: 'load', timeout: 60_000 });
        await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
        await page.addStyleTag({ content: HIDE });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(1500);
        const shot = sharp(await page.screenshot({ type: 'png' })).extract({
          left: 0,
          top: 0,
          width: W,
          height: H,
        });
        const id = `${tpl}.${look}`;
        await shot
          .clone()
          .webp({ quality: 72, effort: 6 })
          .toFile(join(out, 'large', `${id}.${lang}.webp`));
        if (lang === 'en')
          await shot
            .clone()
            .resize({ width: 360 })
            .webp({ quality: 70, effort: 6 })
            .toFile(join(out, `${id}.en.webp`));
        await page.close();
        console.log('wrote', id, lang);
      }
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}
