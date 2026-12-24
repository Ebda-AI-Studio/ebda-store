// @repo-wide-guard
/**
 * GUARD-MARKS-1222: a test joins the repo-wide guards with its own marker line, so no PR edits a shared list. This file is the live
 * proof: it has the marker above and no line in tests/repo-wide-guards.txt.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error - plain .mjs script, no type declarations
import { markedGuards, readMark } from '../../scripts/ci/guard-marks.mjs';
// @ts-expect-error - plain .mjs script, no type declarations
import { repoWideTests } from '../../scripts/ci/pr-unit-select.mjs';

const ROOT = join(__dirname, '../..');
const SELF = 'tests/unit/guard-marks.test.ts';

describe('repo-wide guard markers', () => {
  it('counts only a whole line at the start of a line; a slow one says its measured time', () => {
    const none = { fast: false, slow: false };
    expect(readMark('// @repo-wide-guard\nimport x;\n')).toEqual({ fast: true, slow: false });
    expect(readMark('// @repo-wide-slow 8.6 s: builds repos\n')).toEqual({
      fast: false,
      slow: true,
    });
    expect(readMark('// @repo-wide-slow because\n')).toEqual(none);
    expect(readMark("const s = '// @repo-wide-guard';\n")).toEqual(none);
    expect(readMark('// @repo-wide-guard-not\n')).toEqual(none);
  });

  it('a marked test is collected and runs on a code PR without a line in the shared file', () => {
    expect(readFileSync(join(ROOT, 'tests/repo-wide-guards.txt'), 'utf8')).not.toContain(SELF);
    expect(markedGuards().fast).toContain(SELF);
    expect(repoWideTests(['apps/web/src/lib/some-file.ts'])).toContain(SELF);
    expect(repoWideTests(['docs/x.md'], true)).not.toContain(SELF);
  });
});
