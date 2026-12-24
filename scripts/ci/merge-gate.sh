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
#   GATE EDIT (Ruling PR-TARGET-1): PR quality runs on `pull_request`, so its workflow file comes from the PR. A PR that changes a file that decides
#                       whether a PR may merge (everything under .github/, so also a new or renamed workflow; .pr-quality.json; this gate, its
#                       vendored copy, the queue gate and the scripts that choose which checks run; the tests of all these) is REFUSED (exit 1)
#                       unless its head carries a controller/review or controller/money-review success
#                       status by an allowed account (.github/ai-review/size-stamp.mjs). Unreadable file list = refused (exit 2).
#                       Test seams: MERGE_GATE_GATE_FILES_CMD (changed paths), MERGE_GATE_STATUSES_CMD (commit statuses JSON).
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
# GATE EDIT (see the header): judged by THIS checkout's regex and stamp rule, never by the PR's
if [ -n "${MERGE_GATE_GATE_FILES_CMD:-}" ]; then changed="$(eval "$MERGE_GATE_GATE_FILES_CMD")" || changed=""
elif [ -n "${MERGE_GATE_VIEW_CMD:-}" ]; then changed="(test view)"
else changed="$(gh api --paginate "repos/$repo_arg/pulls/${1:?pr}/files?per_page=100" --jq '.[] | .filename, (.previous_filename // empty)' 2>/dev/null)" || changed=""; fi
[ -n "$changed" ] || { echo "merge-gate: could not read the changed files of PR ${1:-?} in $repo_arg; refusing" >&2; exit 2; }
gate_re='^([.]github/|[.]pr-quality[.]json$|scripts/ci-affected[.]mjs$|scripts/foundation/(merge-gate|migration-guard|protected-provenance-policy[.]mjs$)'
gate_re+='|scripts/ci/(merge-|mq-scope|unit-scope|tested-tree|pr-quality-on-head|pr-unit-select|guard-marks|changed-tests-run|api-smoke-scope|deploy-change-|vitest[.]pr-related)'
gate_re+='|scripts/ci/(protected-review|review-policy-github|review-provenance|test-native-review-target|test-review-policy-github|test-review-provenance)[.]mjs$'
gate_re+='|tests/unit/(ops/merge-gate|merge-queue-|mq-scope|tested-tree|pr-target-retired|pr-quality-guards|review-gate-api|review-provenance-ci|ai-review-|ci-pr-unit-select|ci-lean-structure|migration-guard-ci|deploy-change-label)[^/]*$)'
gate_files="$(grep -E "$gate_re" <<<"$changed" | sort -u | tr '\n' ' ')"
# GitHub lists at most 3000 files of a PR: a longer list is not fully known
[ "$(wc -l <<<"$changed")" -lt 3000 ] || gate_files+="(file list cut at 3000) "
if [ -n "$gate_files" ]; then
  if [ -n "${MERGE_GATE_STATUSES_CMD:-}" ]; then statuses="$(eval "$MERGE_GATE_STATUSES_CMD")" || statuses=""
  else statuses="$(gh api "repos/$repo_arg/commits/${2:?sha}/statuses?per_page=100" 2>/dev/null)" || statuses=""; fi
  if ! why="$(node "$here/../../.github/ai-review/size-stamp.mjs" <<<"$statuses")"; then
    echo "merge-gate: REFUSED PR ${1:-?}: it edits the review gate itself ($gate_files) and ${why:-the stamp could not be read} (Ruling PR-TARGET-1)" >&2; exit 1
  fi
fi
[ "$has_repo" = 1 ] || extra+=(--repo Ebda-AI-Studio/ebda-store)
if [ "$has_wf" != 1 ]; then
  extra+=(--workflows "$here/../../.github/workflows")
  # the Store's list = the derived one plus the AI review (scripts/ci/merge-gate-required.mjs); the vendored gate alone would not ask for it
  if [ -z "${MERGE_GATE_REQUIRED_JSON:-}" ]; then
    MERGE_GATE_REQUIRED_JSON="$(node "$here/merge-gate-required.mjs" "$here/../../.github/workflows")" && [ -n "$MERGE_GATE_REQUIRED_JSON" ] ||
      { echo "merge-gate: could not derive the Store's required checks; refusing" >&2; exit 2; }
    export MERGE_GATE_REQUIRED_JSON
  fi
fi
if [ -z "${MERGE_GATE_MERGE_CMD:-}" ]; then
  # eval'd by the vendored gate, which defines $repo, $pr and $sha there; the script path is absolute (resolved from this file)
  export MERGE_GATE_MERGE_CMD="bash '$here/merge-queue-enqueue.sh' \"\$repo\" \"\$pr\" \"\$sha\""
fi
exec bash "$here/../foundation/merge-gate.sh" "$@" --protected-review ${extra[@]+"${extra[@]}"}
