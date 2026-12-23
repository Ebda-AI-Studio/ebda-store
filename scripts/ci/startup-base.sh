#!/usr/bin/env bash
# The baseline of the Worker startup budget steps in ci.yml: the commit of main that is INSIDE the tested commit, printed
# as a sha. Never the tip of main: main moves between the tested commit being made and the job running, and a tip that
# already holds a faster start fails a PR that changed nothing (178 ms over 178 on #1852, 237 over 236 on #1857).
# pull_request: the first parent of the PR merge commit (the checkout needs fetch-depth: 2). merge_group: the group's base
# sha (MQ_BASE_SHA). A baseline that cannot be found fails the step; it is never skipped.
set -euo pipefail

fail() {
  echo "::error title=startup budget baseline not found::$*" >&2
  exit 1
}

case "${GITHUB_EVENT_NAME:-}" in
  pull_request)
    git rev-parse -q --verify 'HEAD^2^{commit}' >/dev/null ||
      fail "HEAD is not the pull request merge commit with both parents (the checkout needs fetch-depth: 2)"
    git rev-parse -q --verify 'HEAD^1^{commit}' || fail "the first parent of the merge commit is not in this checkout"
    ;;
  merge_group)
    [ -n "${MQ_BASE_SHA:-}" ] || fail "merge_group.base_sha is empty"
    if ! git cat-file -e "${MQ_BASE_SHA}^{commit}" 2>/dev/null; then
      # shallow only inside Actions, never on a developer or agent repo
      shallow=()
      if [ "${GITHUB_ACTIONS:-}" = true ]; then shallow=(--depth=1); fi
      git fetch -q --no-tags ${shallow[@]+"${shallow[@]}"} origin "$MQ_BASE_SHA" ||
        fail "the merge group base ${MQ_BASE_SHA} could not be fetched"
    fi
    git rev-parse -q --verify "${MQ_BASE_SHA}^{commit}" ||
      fail "the merge group base ${MQ_BASE_SHA} is not in this checkout"
    ;;
  *)
    fail "no baseline rule for the event '${GITHUB_EVENT_NAME:-}'"
    ;;
esac
