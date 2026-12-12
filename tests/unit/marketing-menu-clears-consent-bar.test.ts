/**
 * Pre-QA sweep finding 8 (2026-11-10): on a phone the open menu panel ran to 16px above the
 * bottom of the screen while the cookie bar sat fixed over that same strip, so the last row of
 * the menu could not be scrolled clear of the bar. The bar now publishes its height as
 * `--ebda-consent-h` and the panel stops above it. This reads both sources and does the sum,
 * so moving either edge without the other fails here. It names no menu item on purpose: the
 * rule is about the panel's bottom edge, whatever its last row is.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const R = join(__dirname, '../..');
const css = readFileSync(join(R, 'apps/marketing/src/app/globals.css'), 'utf8');
const tracker = readFileSync(join(R, 'packages/shared/src/tracking/browser.ts'), 'utf8');

/** Every rule of the menu sheet: the phone one, then the one from 640px (Ruling SITES-MENU-1). */
const sheetRules = [...css.matchAll(/\n\s*\.nav-menu > ul \{([^}]*)\}/g)].map(m => m[1]);
const HEIGHT =
  /(?:^|\s)(?:max-)?height:\s*calc\(100dvh - (\d+)px - var\(--ebda-consent-h, 0px\)\);/;

describe('menu sheet vs the cookie bar', () => {
  it('both sheet heights subtract the published bar height, with a 0px fallback', () => {
    expect(sheetRules).toHaveLength(2);
    for (const r of sheetRules) expect(r).toMatch(HEIGHT);
  });

  it.each([0, 1])('sheet rule %i: the bottom edge never sits lower than the top of the bar', n => {
    // the sheet hangs from the bottom of the header row, whose height is the row's min-height
    expect(sheetRules[0]).toMatch(/top:\s*100%;/);
    const row = /\n\.header-row \{([^}]*)\}/.exec(css)![1];
    const top = Number(/min-height:\s*(\d+)px/.exec(row)![1]);
    const reserved = Number(HEIGHT.exec(sheetRules[n])![1]);
    // Design v2.1: the bar is docked to the bottom edge (bottom:0), so its offset from the bottom of the screen is 0.
    expect(tracker).toMatch(/position:fixed;inset-inline:0;bottom:0;/);
    const barBottom = 0;
    // panel bottom = top + (vh - reserved - h); bar top = vh - barBottom - h.
    const panelGapFromBottom = reserved - top;
    expect(panelGapFromBottom).toBeGreaterThanOrEqual(barBottom);
  });

  it('the tracker sets and clears exactly that property on the root element', () => {
    expect(tracker).toContain("setProperty('--ebda-consent-h'");
    expect(tracker).toContain("removeProperty('--ebda-consent-h')");
  });
});
