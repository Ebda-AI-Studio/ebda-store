/**
 * Corners stay on the foundation's values (row DESIGN subdomains); control heights are design-target-size-ratchet's job. The baseline is what was there when the guard
 * landed; it only shrinks. After removing some, rewrite it with `node tests/helpers/design-scale-baseline.mjs`.
 */
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { RADIUS } from '@ebda/shared/design';
// @ts-expect-error plain .mjs without types
import { countByFile, cssRadiusIssues, scaleIssues, scanRepo } from '../helpers/design-scale.mjs';
import baseline from './design-scale.baseline.json';

const ROOT = join(__dirname, '../..');

describe('corners (foundation scale)', () => {
  it('the foundation values the scan assumes are still these', () => {
    expect([RADIUS.control, RADIUS.surface]).toEqual([12, 14]);
  });
  it('no new deviation, and a removed one lowers the baseline', () => {
    expect(
      countByFile(scanRepo(ROOT)),
      'corners changed: use rounded-md / rounded-lg / rounded-full; after REMOVING some (or on a fresh main) run `node tests/helpers/design-scale-baseline.mjs`'
    ).toEqual(baseline);
  });
  it('fails on an off-scale corner, passes the scale', () => {
    expect(scaleIssues('<div className="rounded-2xl sm:rounded" />')).toHaveLength(2);
    expect(
      scaleIssues(
        '<div className="rounded-lg rounded-full rounded-t-md rounded-[var(--radius)]" />'
      )
    ).toEqual([]);
  });
  it('fails on an off-scale corner in CSS', () => {
    expect(
      cssRadiusIssues(
        'a{border-radius:8px}\nb{border-radius: var(--ebda-radius-control)}\nc{border-radius:999px}'
      )
    ).toHaveLength(1);
    expect(
      cssRadiusIssues('a{border-radius:0.5rem}\nb{border-radius:12px 8px}\nc{border-radius:0 8px}')
    ).toHaveLength(3);
    expect(cssRadiusIssues('a{border-radius:12px 12px 0 0 !important}')).toEqual([]);
  });
});
