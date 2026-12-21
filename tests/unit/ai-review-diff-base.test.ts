/**
 * Register row 3338 (G53): the AI review must size and review the PR's OWN diff (merge-base, `origin/<base>...head`), never
 * `origin/<base>..head`, which after a main merge also counts everything main gained and refuses a small PR as over 400 KB.
 * This reads the workflow from disk (tests/repo-wide-guards.txt).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const raw = readFileSync('.github/workflows/ai-review.yml', 'utf8');
const diffCommands = raw.split('\n').filter(l => /^\s*git diff\b/.test(l));

describe('ai-review.yml diff base', () => {
  it('has both the changed-file list and the sized diff', () => {
    expect(diffCommands.some(l => l.includes('--name-status'))).toBe(true);
    expect(diffCommands.some(l => l.includes('--unified=3'))).toBe(true);
  });

  it('every git diff is a three-dot (merge-base) range against the base ref', () => {
    for (const l of diffCommands) {
      expect(l, l).toMatch(/"origin\/\$BASE_REF\.\.\.refs\/pr\/head"/);
      expect(l, l).not.toMatch(/\$BASE_REF\.\.refs/);
    }
  });
});
