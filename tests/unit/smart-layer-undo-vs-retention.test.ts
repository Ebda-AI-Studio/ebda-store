/**
 * SMART-LAYER-B-1221 (docs/plans/2026-12-21-smart-layer-phase-b.md, gap 2): the journal's retention must outlive the 24 h undo window, or
 * `purgeBefore` would delete an applied change a merchant can still undo (it would answer not_found instead of undoing).
 */
import { describe, expect, it } from 'vitest';
import { UNDO_WINDOW_MS } from '@ebda/shared/smart-layer';
import { RETENTION_MS } from '../../packages/repo/src/do/smart-layer';

describe('smart layer journal retention vs the undo window', () => {
  it('the undo window is 24 h', () => {
    expect(UNDO_WINDOW_MS).toBe(24 * 3600 * 1000);
  });
  it('retention is at least a week longer than the undo window, so a purge never takes an undoable change', () => {
    expect(RETENTION_MS).toBeGreaterThanOrEqual(UNDO_WINDOW_MS + 7 * 24 * 3600 * 1000);
  });
});
