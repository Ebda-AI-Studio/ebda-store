/**
 * Register row 805: the tap-target guard must fail on a page where it measured no control at all (a blank or error-shell page has zero
 * offenders and used to pass). countTapTargets is the number the guard asserts on; this pins it on a real Chromium page.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import { CONTROL_SELECTOR, countTapTargets } from '../tap-targets/measure';

const read = (f: string) => readFileSync(path.resolve(__dirname, '../tap-targets', f), 'utf8');

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
});
afterAll(async () => {
  await browser?.close();
});

describe('countTapTargets', () => {
  it('is 0 on a blank page, so the guard assertion fails there', async () => {
    await page.setContent('<html><body></body></html>');
    expect(await countTapTargets(page)).toBe(0);
    await page.setContent('<html><body><main>Error</main><button hidden>x</button></body></html>');
    expect(await countTapTargets(page)).toBe(0);
  });
  it('counts only rendered controls', async () => {
    await page.setContent(
      '<body><a href="/x">a</a><button>b</button><button style="display:none">c</button><input type="hidden"><input type="text"></body>'
    );
    expect(await countTapTargets(page)).toBe(3);
  });
});

describe('the guard uses it', () => {
  it('walks the same selector as measureTapTargets', () => {
    expect(read('measure.ts').split(CONTROL_SELECTOR).length - 1).toBeGreaterThanOrEqual(1);
    expect(read('measure.ts')).toMatch(/const SELECTOR =\s*'a\[href\], button,/);
    const inner = /const SELECTOR =\s*'([^']+)'/.exec(read('measure.ts'))?.[1];
    expect(inner).toBe(CONTROL_SELECTOR);
  });
  it('the spec asserts more than 0 controls measured on every checked page, and measures the bar on short phones', () => {
    const spec = read('storefront-tap-targets.e2e.ts');
    expect(spec).toMatch(
      /const controls = await countTapTargets\(page\);[\s\S]{0,300}?\.toBeGreaterThan\(0\)/
    );
    expect(spec).toContain('width: 360, height: 800');
    expect(spec).toContain('width: 320, height: 568');
  });
});
