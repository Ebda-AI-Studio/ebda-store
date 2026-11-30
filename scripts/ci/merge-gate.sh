#!/usr/bin/env bash
# Thin wrapper (F10): the merge gate is vendored from the foundation as scripts/foundation/merge-gate.sh; never edit that copy (`ebda-foundation
# check` fails on a changed byte). This only supplies the Store's defaults, so every existing call keeps working unchanged:
#   --repo      defaults to Ebda-AI-Studio/ebda-store
#   --workflows defaults to THIS checkout's .github/workflows (the required checks come from the Store's own workflows)
#   RED MAIN (Ruling CI-LEAN-1): while an issue labelled `ci-main-red` is open (opened by ci.yml's notify-failure when the full lane is red on
#                       main) the gate REFUSES (exit 3) every PR except one labelled `fixes-main-red`. A gh error also refuses (exit 2).
#                       MERGE_GATE_SKIP_RED_MAIN=1 (exactly 1, loud) bypasses it; MERGE_GATE_RED_MAIN_CMD (prints "<open-issue-count> <fix-label:true|false>")
#                       replaces the live probe. MERGE_GATE_VIEW_CMD alone does NOT skip it (a no-network seam must opt out explicitly).
#   MERGE_GATE_MERGE_CMD defaults to scripts/ci/merge-queue-enqueue.sh: main has a merge queue, so a plain direct merge call is refused and the
#                       final step must ENQUEUE the PR pinned to the verified head. An explicit MERGE_GATE_MERGE_CMD still wins.
# usage: scripts/ci/merge-gate.sh <pr> <expected-head-sha> [options]   (options, test seams and exit codes: see scripts/foundation/merge-gate.sh)
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
has_repo=0; has_wf=0
for a in "$@"; do
  case "$a" in
    --repo) has_repo=1 ;; --workflows) has_wf=1 ;;
    --repo=*|--workflows=*) echo "merge-gate: the '$a' form is not supported (the vendored gate takes '--repo OWNER/NAME' as two words); refusing" >&2; exit 64 ;;
    *) ;;
  esac
done
extra=()
repo_arg=Ebda-AI-Studio/ebda-store
prev=""
for a in "$@"; do [ "$prev" = --repo ] && repo_arg="$a"; prev="$a"; done
# Only the exact value 1 skips (0, "false", "" all RUN the check), and a skip is loud. Test seams that avoid the network (MERGE_GATE_VIEW_CMD)
# do NOT skip it implicitly: they set MERGE_GATE_SKIP_RED_MAIN=1 or supply MERGE_GATE_RED_MAIN_CMD.
if [ "${MERGE_GATE_SKIP_RED_MAIN:-}" = 1 ]; then
  echo "merge-gate: WARNING red-main check SKIPPED (MERGE_GATE_SKIP_RED_MAIN=1); main may be RED" >&2
else
  if [ -n "${MERGE_GATE_RED_MAIN_CMD:-}" ]; then probe="$(eval "$MERGE_GATE_RED_MAIN_CMD")" || probe=""
  else
    probe="$(printf '%s %s' \
      "$(gh issue list --repo "$repo_arg" --label ci-main-red --state open --json number --jq length 2>/dev/null)" \
      "$(gh pr view "${1:?pr}" --repo "$repo_arg" --json labels --jq '[.labels[].name] | index("fixes-main-red") != null' 2>/dev/null)")" || probe=""
  fi
  red_n="${probe%% *}"; red_fix="${probe#* }"
  case "$red_n" in ''|*[!0-9]*) echo "merge-gate: could not read the ci-main-red state of $repo_arg (gh failed); refusing" >&2; exit 2 ;; *) ;; esac
  if [ "$red_n" -gt 0 ] && [ "$red_fix" != true ]; then
    echo "merge-gate: main is RED ($red_n open ci-main-red issue(s) in $repo_arg): only a PR labelled fixes-main-red may merge; refusing" >&2; exit 3
  fi
fi
[ "$has_repo" = 1 ] || extra+=(--repo Ebda-AI-Studio/ebda-store)
[ "$has_wf" = 1 ] || extra+=(--workflows "$here/../../.github/workflows")
if [ -z "${MERGE_GATE_MERGE_CMD:-}" ]; then
  # eval'd by the vendored gate, which defines $repo, $pr and $sha there; the script path is absolute (resolved from this file)
  export MERGE_GATE_MERGE_CMD="bash '$here/merge-queue-enqueue.sh' \"\$repo\" \"\$pr\" \"\$sha\""
fi
exec bash "$here/../foundation/merge-gate.sh" "$@" ${extra[@]+"${extra[@]}"}
