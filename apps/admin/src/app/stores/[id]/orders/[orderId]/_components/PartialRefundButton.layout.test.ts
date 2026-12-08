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
});
