#!/usr/bin/env bash
# Thin wrapper (F10): the merge gate is vendored from the foundation as scripts/foundation/merge-gate.sh; never edit that copy (`ebda-foundation
# check` fails on a changed byte). This only supplies the Store's defaults, so every existing call keeps working unchanged:
#   --repo      defaults to Ebda-AI-Studio/ebda-store
#   --workflows defaults to THIS checkout's .github/workflows (the required checks come from the Store's own workflows)
#   MERGE_GATE_MERGE_CMD defaults to scripts/ci/merge-queue-enqueue.sh: main has a merge queue, so a plain direct merge call is refused and the
#                       final step must ENQUEUE the PR pinned to the verified head. An explicit MERGE_GATE_MERGE_CMD still wins.
# usage: scripts/ci/merge-gate.sh <pr> <expected-head-sha> [options]   (options, test seams and exit codes: see scripts/foundation/merge-gate.sh)
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
has_repo=0; has_wf=0
for a in "$@"; do
  case "$a" in --repo) has_repo=1 ;; --workflows) has_wf=1 ;; *) ;; esac
done
extra=()
[ "$has_repo" = 1 ] || extra+=(--repo Ebda-AI-Studio/ebda-store)
[ "$has_wf" = 1 ] || extra+=(--workflows "$here/../../.github/workflows")
if [ -z "${MERGE_GATE_MERGE_CMD:-}" ]; then
  # eval'd by the vendored gate, which defines $repo, $pr and $sha there; the script path is absolute (resolved from this file)
  export MERGE_GATE_MERGE_CMD="bash '$here/merge-queue-enqueue.sh' \"\$repo\" \"\$pr\" \"\$sha\""
fi
exec bash "$here/../foundation/merge-gate.sh" "$@" ${extra[@]+"${extra[@]}"}
