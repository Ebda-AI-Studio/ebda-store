#!/usr/bin/env bash
# CI-DEAD-RUNS-1222: cancel waiting CI runs whose commit is no longer the head of any open PR.
# Why: closing or folding a PR does not stop its runs. On 2026-12-22, 79 of 155 waiting runs were for dead heads and the
# merge queue sat behind them for 80+ minutes.
# Usage: cancel-dead-runs.sh <owner/repo>   (needs GH_TOKEN with actions: write and pull-requests: read; REST only)
# Touches ONLY pull_request runs and AI-review workflow_run runs that name a 40-char sha. Never push, merge_group, schedule,
# dynamic or deploy runs. Any failed read, or an empty open-PR list, cancels nothing (exit 2).
set -euo pipefail
GH="${GH_BIN:-gh}"
repo="${1:?usage: cancel-dead-runs.sh <owner/repo>}"
# The workflow that runs this script: two PRs closing together must not cancel each other's sweep.
self=".github/workflows/ci-full-pr.yml"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

fail() { echo "cancel-dead-runs: $1; nothing cancelled" >&2; exit 2; }

# Runs first, open heads second: a push in between makes a run look live, never dead.
for st in queued pending in_progress; do
  "$GH" api --paginate "repos/$repo/actions/runs?status=$st&per_page=100" \
    --jq '.workflow_runs[] | {id, event, name, path: (.path // ""), title: (.display_title // ""), sha: .head_sha}' \
    >> "$tmp/runs" || fail "could not list $st runs"
done
"$GH" api --paginate "repos/$repo/pulls?state=open&per_page=100" --jq '.[].head.sha' > "$tmp/heads" \
  || fail "could not list open PRs"
[ -s "$tmp/heads" ] || fail "the open-PR list is empty"

jq -rs --rawfile heads "$tmp/heads" --arg self "$self" '
  ($heads | split("\n") | map(select(length == 40))) as $open
  | unique_by(.id)[]
  | select(.path | startswith($self) | not)
  | . + {target: (if .event == "pull_request" then .sha
                  elif .event == "workflow_run" and (.name | startswith("AI review"))
                    then ([(.name + " " + .title) | scan("[0-9a-f]{40}")] | last)
                  else null end)}
  | select(.target != null)
  | select(.target as $t | $open | index($t) | not)
  | [.id, .event, .target[0:10], .name[0:30]] | @tsv' "$tmp/runs" > "$tmp/dead"

cat "$tmp/dead"
ok=0; missed=0
while IFS=$'\t' read -r id _; do
  if "$GH" api -X POST "repos/$repo/actions/runs/$id/cancel" --silent >/dev/null 2>&1; then ok=$((ok + 1)); else missed=$((missed + 1)); fi
done < "$tmp/dead"
echo "cancelled $ok dead runs in $repo ($missed refused: usually already finished)"
