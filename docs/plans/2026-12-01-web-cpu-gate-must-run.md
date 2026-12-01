# The Worker start-up CPU gate must run (Ruling WORKER-CPU-GATE-1)

Register FOUND: "CI: the Worker dry-run (web) check silently SKIPS its CPU gates on pull requests".

## Cause

`scripts/ci/worker-startup-budget.mjs` builds the PR base (`--baseline-ref origin/main`) in a throwaway git worktree and
borrowed `node_modules` / `packages/*/dist` by SYMLINK. Turbopack (`next build` inside the OpenNext build of the web and admin
Workers) refuses files outside the worktree root: `Could not find the Next.js package (next/package.json)`. The warning printed only
the first line of the error, and the code then set `skipCpu` while the relative comparison also needs the baseline, so both CPU
gates were off and the job stayed green.

## Change

1. Borrow deps by hardlink copy (`cp -a -l`, plain copy across devices), never symlink.
2. `cpuGate()` / `verdict()`: the absolute ceiling is skipped only in `relative` mode (baseline built, named reason, a baseline
   measurement the relative check uses); a requested baseline that cannot be built enforces the ABSOLUTE ceiling, prints the full
   error as a `::warning` annotation and on stderr, and records it in the JSON record.
3. ci.yml: push to main adds the web leg to the existing `worker-dry-run` matrix (absolute arm).
4. ci-affected: the script change dry-runs web, admin and api.

## Verify

Unit guard in tests/unit/worker-startup-budget.test.ts (mutation: re-skip on baseline failure fails 2 tests); this PR's own
"Worker dry-run (web)" log shows baseline built, relative numbers printed.
