/**
 * Row 3791: bringing the current tab of a sideways strip into view must use `inline: 'nearest'`.
 * `center` (or `start` / `end`) also moves a tab that is already visible, which pushes the strip's
 * start out of view. Vertical `block` scrolls are not a strip and are not checked.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../../../../..');
const DIRS = ['apps/admin/src', 'apps/orders/src', 'apps/web/src', 'packages/ui/src'];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('sideways strips', () => {
  const files = DIRS.flatMap(d => sources(join(ROOT, d)));

  it('finds the scrolls it is meant to check', () => {
    const scrolling = files.filter(f => /inline: *'nearest'/.test(readFileSync(f, 'utf8')));
    expect(scrolling.length).toBeGreaterThanOrEqual(2);
  });

  it('never centres or pins an element sideways', () => {
    const offenders = files
      .filter(f => /inline: *['"](?:center|start|end)['"]/.test(readFileSync(f, 'utf8')))
      .map(f => relative(ROOT, f));
    expect(offenders).toEqual([]);
  });
});
