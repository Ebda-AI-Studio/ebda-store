import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The partial-refund dialog is taller than a laptop screen: its action row stays pinned inside the dialog's scroll area. */
describe('partial refund dialog layout', () => {
  it('pins the Cancel / Refund now row to the bottom of the scroll area', () => {
    const src = readFileSync(new URL('./PartialRefundButton.tsx', import.meta.url), 'utf8');
    const row = /data-testid="partial-refund-actions"\s+className="([^"]*)"/.exec(src)?.[1] ?? '';
    expect(row).toContain('sticky');
    expect(row).toContain('bottom-0');
    expect(row).toContain('bg-background');
  });
});
