#!/usr/bin/env bash
# preflight.sh - the cheap checks to run on the Mac BEFORE a push (FLOW-OPT-1, HEAVY-ON-CI-1216). Not part of the pre-push hook (MAC-LIGHT-1: pre-push stays light).
#
#   bash scripts/ci/preflight.sh [--base <ref>] [--body-file <file>]
#
# Exactly four things, from the changed-file list of this branch against the base (default origin/main):
#   1. the related unit tests: the same selection CI makes (scripts/ci/pr-unit-select.mjs), run with `vitest related`
#   2. the repo-wide guards, ALWAYS, whatever changed (tests/repo-wide-guards.txt: the tree-walking tests no related run finds)
#   3. the PR body check (.github/pr-quality/pr-body-check.mjs) on the open PR's body, or --body-file
#   4. the "## Preflight" reminder: heavy suites (workerd, workers-do, builds, startup budget, full unit) run in CI on the draft PR, never here
# Exit 0 = everything that ran passed. Prints one summary line per step; paste them into the PR's "## Preflight" section.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"

base="origin/main"
body_file=""
while [ $# -gt 0 ]; do
  case "$1" in
    --base) base="$2"; shift 2 ;;
    --body-file) body_file="$2"; shift 2 ;;
    *) echo "usage: preflight.sh [--base <ref>] [--body-file <file>]" >&2; exit 2 ;;
  esac
done

fail=0
related_skipped=0

# vitest can exit 0 and still report "Unhandled Errors" (a timer firing after teardown, a rejected promise): that is a failure here too.
run_vitest() {
  local out rc unhandled
  out="$(mktemp)"
  "$@" >"$out" 2>&1
  rc=$?
  tail -6 "$out"
  unhandled="$(grep -c 'Unhandled Errors' "$out")"
  rm -f "$out"
  if [ "${unhandled:-0}" -gt 0 ]; then echo "preflight: vitest reported Unhandled Errors"; return 1; fi
  return "$rc"
}
sha="$(git merge-base "$base" HEAD 2>/dev/null)" || { echo "preflight: no merge base with $base (git fetch origin first)" >&2; exit 2; }
changed="$(git diff --name-only --no-renames "$sha" HEAD)"
echo "preflight: $(printf '%s\n' "$changed" | grep -c .) changed file(s) against $base"

# 1. related unit tests, selected exactly like CI
sel="$(node scripts/ci/pr-unit-select.mjs --base "$sha" 2>/dev/null)"
mode="$(printf '%s\n' "$sel" | sed -n 's/^unit_mode=//p' | head -1)"
related=()
while IFS= read -r f; do [ -n "$f" ] && related+=("$f"); done < <(printf '%s\n' "$sel" | sed -n '/^unit_related<</,/^UNIT_RELATED_EOF$/p' | sed '1d;$d')
if [ "$mode" = related ] && [ "${#related[@]}" -gt 0 ]; then
  echo "== 1. related unit tests (${#related[@]} file(s))"
  if run_vitest npx vitest related --run "${related[@]}" --config scripts/ci/vitest.pr-related.config.ts --passWithNoTests --retry=0; then echo "preflight 1 related: PASS"; else echo "preflight 1 related: FAIL"; fail=1; fi
else
  related_skipped=1
  echo "preflight 1 related: SKIP (mode=${mode:-unknown}: the diff touches shared config or is too wide for a related run; CI runs the full unit suite)"
fi

# 2. the repo-wide guards, always
marked="$(node scripts/ci/guard-marks.mjs fast)" || { echo "preflight 2 guards: FAIL (marked tests unreadable)"; fail=1; }
mapfile -t guards < <({ sed 's/#.*//' tests/repo-wide-guards.txt; echo "$marked"; } | sed 's/[[:space:]]*$//' | grep -v '^$' | sort -u)
echo "== 2. repo-wide guards (${#guards[@]}), always"
if run_vitest npx vitest run "${guards[@]}" --retry=0; then echo "preflight 2 guards: PASS (${#guards[@]} files)"; else echo "preflight 2 guards: FAIL"; fail=1; fi

# 3. the PR body check
body=""
title=""
branch="$(git rev-parse --abbrev-ref HEAD)"
if [ -n "$body_file" ]; then
  body="$(cat "$body_file")"
  title="$(git log -1 --format=%s)"
elif command -v gh >/dev/null 2>&1 && pr_json="$(gh pr view --json body,title 2>/dev/null)"; then
  body="$(printf '%s' "$pr_json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).body||""))')"
  title="$(printf '%s' "$pr_json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).title||""))')"
fi
if [ -n "$body" ]; then
  echo "== 3. PR body check"
  if PR_BODY="$body" PR_TITLE="$title" PR_BRANCH="$branch" CHANGED_FILES="$changed" PR_QUALITY_CONFIG=.pr-quality.json node .github/pr-quality/pr-body-check.mjs; then echo "preflight 3 body: PASS"; else echo "preflight 3 body: FAIL"; fail=1; fi
else
  echo "preflight 3 body: SKIP (no open PR for this branch and no --body-file; open the draft PR, then run it again)"
fi

# 4. the reminder
echo "== 4. not run here, by rule (HEAVY-ON-CI-1216): workers-test, workers-do, builds, startup budget, full unit. Push as a DRAFT PR; GitHub runs them."
echo "   Put the lines above under \"## Preflight\" in the PR body (the body check warns when it is missing)."
if [ "$fail" -ne 0 ]; then
  echo "PREFLIGHT FAILED: a step above failed."
elif [ "$related_skipped" -eq 1 ]; then
  # Say WHAT did not run, by name: with the related run skipped, the guards above are all that ran here.
  mapfile -t slow < <({ sed 's/#.*//' tests/repo-wide-slow.txt 2>/dev/null; node scripts/ci/guard-marks.mjs slow; } | sed 's/[[:space:]]*$//' | grep -v '^$' | sort -u)
  echo "preflight: guards NOT run here (${#slow[@]} slow scanners, tests/repo-wide-slow.txt; the merge queue runs them) and every other unit test (the related run was skipped; CI runs the full suite):"
  for s in "${slow[@]}"; do echo "   - $s"; done
  echo "PREFLIGHT INCOMPLETE: the related unit run was SKIPPED (the diff is full), so only the guards ran. This is NOT green for the unit suite: run the changed areas' tests yourself (vitest related on the changed source files) before the push."
else
  echo "PREFLIGHT OK: every step that ran passed."
fi
exit "$fail"
