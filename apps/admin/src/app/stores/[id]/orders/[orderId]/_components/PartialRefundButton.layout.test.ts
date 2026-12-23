import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The partial-refund dialog is taller than a laptop screen: its action row stays pinned inside the dialog's scroll area. */
describe('partial refund dialog layout', () => {
  it('pins the Cancel / Refund now row to the bottom of the scroll area', () => {
    const src = readFileSync(new URL('./PartialRefundButton.tsx', import.meta.url), 'utf8');
    const row = /data-testid="partial-refund-actions"\s+className="([^"]*)"/.exec(src)?.[1] ?? '';
    expect(row).toContain('sticky');
    expect(row).toContain('bg-background');
    // No strip under the row: the scroll area pads 16 px below its content, so the row pins 16 px lower (`-bottom-4`), and its
    // negative bottom margin is forced (`!-mb-4`) because the parent's `space-y-4` would reset it to 0. Either one alone leaves
    // 16 px (measured in Chrome: margin only = 16 px; bottom only = 16 px at the end of the scroll; both = 0 px at the top and the
    // end). Class names are all a unit test sees; the measured result is in the PR.
    const classes = row.split(/\s+/);
    expect(classes).toContain('-bottom-4');
    expect(classes).toContain('!-mb-4');
    expect(classes).not.toContain('bottom-0');
  });

  // Register row 3310: the amount was only in the body, below the fold; it now also sits in the pinned row, next to "Refund now"
  it('shows the amount inside the pinned row, from the same figure as the estimate, only when there is one', () => {
    const src = readFileSync(new URL('./PartialRefundButton.tsx', import.meta.url), 'utf8');
    const row = src.slice(src.indexOf('data-testid="partial-refund-actions"'));
    const amount = row.indexOf('data-testid="refund-footer-amount"');
    expect(amount).toBeGreaterThan(0);
    // inside the pinned row, before the confirm button
    expect(amount).toBeLessThan(row.indexOf("t('confirm')"));
    const span = row.slice(amount - 140, row.indexOf('</span>', amount));
    expect(span).toContain('items.length > 0 && !loading && figure');
    // the same figure in the row and in the line above: `shownMinor`, the method's own figure and nothing added to it
    expect(span).toContain('minorToDecimalString(shownMinor)');
    expect(src).toContain('const shownMinor = figure ? figure.outside + figure.wallet : 0;');
  });
});
