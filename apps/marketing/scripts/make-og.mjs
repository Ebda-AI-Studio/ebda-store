// Generates public/og.png (Arabic) and public/og-en.png (English), 1200x630: the night ground with the Ebda Store
// lockup reversed to cream, the sign-up button's own words, a gold rule and four photos of the looks in phones (Qamar,
// Jasmine oil, Jasmine, Dahab; no lantern, no ornament). Also public/og-whatsapp.png (unchanged, light canvas).
// Re-run with `npm run og -w apps/marketing` (Chromium + network for the Cairo font, as make-og-verticals.mjs).
import { createRequire } from 'node:module';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const { chromium } = createRequire(import.meta.url)('@playwright/test');
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const brand = path.join(dir, '..', '..', '..', 'brand', 'logo');
const NIGHT = '#0A0B0C';
const CREAM = '#FAF8F3';
const GOLD = '#B08D57';
const LIFT = '#CBA873';
const CANVAS = '#FAFAFA';
const MUTED = '#575C5D';
const W = 1200;
const H = 630;

const ogText = readFileSync(path.join(brand, 'og-text.svg'), 'utf8');
const pathOf = role => ogText.match(new RegExp(`data-role="${role}" d="([^"]+)"`))[1];
// The approved lockup is drawn for light grounds: its ink turns cream on night, as in 01c-primary-logo-reversed.
const lockupUri =
  'data:image/svg+xml;base64,' +
  Buffer.from(
    readFileSync(path.join(brand, 'svg', '04a-product-store.svg'), 'utf8').replaceAll(NIGHT, CREAM)
  ).toString('base64');
const photo = name =>
  'data:image/webp;base64,' +
  readFileSync(path.join(dir, 'looks', 'img', `${name}.webp`)).toString('base64');
const PHONES = ['qa__hero', 'ja__hero', 'jb__hero', 'da__hero'];

const html = (lang, words) => `<!doctype html><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@700&display=block" rel="stylesheet">
<style>
  *{margin:0;box-sizing:border-box}
  body{width:${W}px;height:${H}px;background:${NIGHT};position:relative;overflow:hidden;font-family:'Cairo',sans-serif}
  .lock{position:absolute;left:76px;top:70px;height:190px}
  .words{position:absolute;left:76px;top:286px;width:480px;color:${CREAM};font-weight:700;font-size:58px;line-height:1.4;white-space:nowrap}
  .rule{position:absolute;left:76px;top:396px;width:96px;height:4px;background:${GOLD}}
  .url{position:absolute;left:76px;top:516px;color:${LIFT};font-size:28px;font-weight:700}
  .ph{position:absolute;width:136px;height:290px;border-radius:32px;background:#1C1C1E;padding:5px;outline:1px solid ${GOLD}}
  .ph div{width:100%;height:100%;border-radius:27px;background-size:cover;background-position:center}
</style>
<img class="lock" src="${lockupUri}" alt="">
<div class="words" dir="${lang === 'ar' ? 'rtl' : 'ltr'}" style="text-align:left">${words}</div>
<div class="rule"></div><div class="url">ebda.app</div>
${PHONES.map((p, i) => `<div class="ph" style="left:${600 + i * 142}px;top:${i % 2 ? 190 : 90}px"><div style="background-image:url(${photo(p)})"></div></div>`).join('')}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H } });
for (const [file, lang, words] of [
  ['og.png', 'ar', 'افتح متجرك'],
  ['og-en.png', 'en', 'Open your store'],
]) {
  await page.setContent(html(lang, words), { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.load('700 58px Cairo'));
  const out = path.join(dir, file);
  await sharp(await page.screenshot())
    .png({ palette: true, quality: 90, effort: 10, dither: 0.6 })
    .toFile(out);
  console.log(file, Math.round(statSync(out).size / 1024) + ' KB');
}
await browser.close();

// ---- og-whatsapp.png: the Ebda Chat page. The approved Chat product lockup (04b), a gold rule and the outlined
// address line on the same light canvas; no tagline (the outlined tagline above is the Store's), no phones.
const waSvg = readFileSync(path.join(brand, 'svg', '04b-product-chat.svg'), 'utf8');
const waInner = waSvg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const [, , waW, waH] = waSvg
  .match(/viewBox="([^"]+)"/)[1]
  .split(/\s+/)
  .map(Number);
const WA_H = 300;
const waLockup = `<svg x="76" y="110" width="${(WA_H * waW) / waH}" height="${WA_H}" viewBox="0 0 ${waW} ${waH}">${waInner}</svg>`;
const waOg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<title>ابدأ شات · Ebda Chat</title>
<rect width="${W}" height="${H}" fill="${CANVAS}"/>
${waLockup}
<rect x="76" y="446" width="96" height="4" fill="${GOLD}"/>
<g transform="translate(0 38)"><path d="${pathOf('url')}" fill="${MUTED}"/></g>
</svg>
`;
await sharp(Buffer.from(waOg))
  .png({ compressionLevel: 9 })
  .toFile(path.join(dir, 'og-whatsapp.png'));
console.log('wrote og-whatsapp.png');
