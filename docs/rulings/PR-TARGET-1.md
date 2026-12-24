# PR-TARGET-1: no workflow uses `pull_request_target`

Ruling PR-TARGET-1 (2026-12-08) - GitHub blocks `pull_request_target` on public repositories by default. The block stays on; the two
workflows that used the event moved off it. Evidence: the last `PR quality` and `AI review` runs with jobs are from 2026-12-02 09:48Z,
every later one ended as `startup_failure`, which puts no check on the pull request, and 39 pull requests merged without them.

- **PR quality** runs on `pull_request`: read-only token, no secret. The guard scripts and baselines still come from the base branch.
  The workflow file now comes from the pull request, so `scripts/ci/merge-gate.sh` refuses a pull request that edits the gate unless its
  head carries a `controller/review` or `controller/money-review` success status by an allowed account. "The gate" is every file that
  decides whether a pull request may merge: all of `.github/`, `.pr-quality.json`, the merge gate and its vendored copy, the queue gate, the
  scripts that choose which checks run, and the tests of these. Baselines and budgets are not in it.
- **Dependabot** writes its own descriptions. The description rules do not apply to a pull request that Dependabot opened from this
  repository while every commit on it is Dependabot's, signed by GitHub. With one commit by anyone else they apply in full.
- **AI review** is split. `ai-review-request.yml` (`pull_request`, `permissions: {}`) only announces a change. `ai-review.yml` then runs
  from the default branch on `workflow_run`. It takes the head sha, branch and repository from GitHub's event, finds the pull request
  through the API, reads no artifact and never checks out the pull request. The job with the secret does not run for a fork. The verdict is
  the commit status `AI review` on the head.
- **An approval by hand is for one commit.** The controller stamps the exact sha, then a person adds `ai-review-passed` (which starts the
  review workflow again). The label alone approves nothing. A pull request from a fork writes no verdict on a commit that is also the head of
  a pull request of this repository.
- **Drafts are not reviewed (2026-12-22).** Their request is skipped, which starts no runner; marking the pull request ready sends the real
  request. A new head cancels the review of the head it replaced.
- **A missing check blocks.** The three PR quality checks, `AI review request` and the `AI review` status are on the merge gate's list, and the
  `Merge queue gate` check fails a merge group whose pull request has no green PR quality run on its head
  (`scripts/ci/pr-quality-on-head.mjs`). Only a run of that pull request counts; with a second pull request from the same branch at the same
  commit the runs cannot be told apart, and the queue asks for a new commit. The `AI review` status blocks when it is missing since
  2026-12-22 (`scripts/ci/merge-gate-required.mjs`); before that a ready pull request whose review never started looked green.

Options not taken: allowing the event by policy (removes a protection); the secret on a `pull_request` job (the pull request's own workflow
file would run next to it); handing the diff over as an artifact (untrusted input for no gain, the diff can be fetched).

Cost if wrong: a pull request opened before this change has no PR quality run until its next push, description edit or reopen, and waits.
Pinned by `tests/unit/pr-target-retired.test.ts`, `tests/unit/review-gate-api.test.ts` and `tests/unit/ops/merge-gate.test.ts`.
