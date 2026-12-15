/**
 * CI-LEAN-1: vitest config for the PR `vitest related` run. It IS vitest.config.ts (same aliases, setup, excludes, timeouts) with `include`
 * narrowed to the roots the full unit job runs (scripts/ci/unit-scope.mjs derives them from ci.yml), so a changed source reached by an
 * integration test never makes the unit job run that test (it needs a database the unit job does not have).
 */
import { defineConfig } from 'vitest/config';
import base from '../../vitest.config';
// @ts-expect-error - plain .mjs script, no type declarations
import { loadScope, includeGlobs } from './unit-scope.mjs';

const root = (base as { test?: Record<string, unknown> }).test ?? {};

// The setup files come from the base config untouched; fail loudly (not silently) if the git-env scrub (tests/setup-git-env.ts) ever drops out.
if (!((root.setupFiles as string[] | undefined) ?? []).includes('./tests/setup-git-env.ts'))
  throw new Error('vitest.config.ts no longer loads ./tests/setup-git-env.ts');

export default defineConfig({
  ...(base as object),
  test: { ...root, include: includeGlobs(loadScope()) },
});
