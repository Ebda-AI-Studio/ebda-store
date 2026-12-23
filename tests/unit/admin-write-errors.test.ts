/**
 * `apiPost` and friends never throw: a refusal comes back as `{ error }`. A call whose answer is thrown away therefore looks
 * like a success to the merchant (a deactivate, a delete or a removed size that did not happen). This lists the calls that
 * may still do that, so a new one fails here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(process.cwd(), 'apps/admin/src');

/** file -> how many of its write calls may ignore the answer, and why. */
const ALLOWED: Record<string, number> = {
  // background: draft preview token, stored file cleanup, push sign-up
  'components/ImageUpload.tsx': 1,
  'app/stores/[id]/builder/_components/BuilderEditor.tsx': 1,
  'lib/push-opt-in.ts': 1,
  // test provider only, then the page reloads and shows the real state
  'app/stores/[id]/billing/page.tsx': 1,
  // the job list is reloaded and shows the real state
  'app/stores/[id]/ai-tools/page.tsx': 1,
  // the banner stays up when the reject fails
  'app/stores/[id]/gold-rates/page.tsx': 1,
  // super admin only, reloaded from the server
  'app/ci-insights/page.tsx': 2,
  // a value or variant that was not made shows as a failed row in the count that follows
  'app/stores/[id]/products/[productId]/variants/_components/SimpleVariantsForm.tsx': 1,
};

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(path) && !/\.test\./.test(path) ? [path] : [];
  });

describe('admin writes read their answer', () => {
  it('has no new write call that throws its answer away', () => {
    const found: Record<string, number> = {};
    for (const file of files(SRC)) {
      const hits = readFileSync(file, 'utf8').match(
        /^[ \t]*(await|void) api(Post|Put|Delete|Patch)\b/gm
      );
      if (hits) found[relative(SRC, file)] = hits.length;
    }
    // At most, not exactly: a file that starts reading its answers must not fail here.
    expect(Object.entries(found).filter(([file, n]) => n > (ALLOWED[file] ?? 0))).toEqual([]);
  });
});
