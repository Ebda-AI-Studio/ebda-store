Ruling DEPLOY-GAP-1222 (2026-12-22) - a merged change must reach production even when its own deploy run never ran.

- **Compare from what is live.** `scripts/ci/deploy-plan.mjs` compares main with the commit the app serves (`/health`; for a static site, the newest run whose `deploy` job succeeded), not with the previous push. Unknown live commit = deploy.
- **Not over a newer commit.** When the live commit can be read, a push run (also a re-run, also with `[force-deploy]`) never deploys an older commit over it. Two ways remain for an old commit to go live: a re-run of an old push while the live commit cannot be read, and a deploy started by hand.
- **Order.** `scripts/ci/deploy-order.mjs` waits until the app that goes first lacks nothing of this commit, including a change from an earlier push.
- **Detect.** `cf-deploy-gap.yml` runs every 30 minutes and is red (issue + Telegram) when an app lacks a merged change and no open deploy run carries it (a re-run of an old commit does not count). The message names the last run and the command that deploys main.
- **Never restart.** The check only reads (`actions: read`). GitHub does not record who cancelled a run, so a lost deploy cannot be told from one a person stopped. A person decides.

Evidence: GitHub keeps one waiting run per concurrency group; the waiting API deploy of #1582 (a money change) was replaced by the run of a push that did not touch the API, whose plan then said "nothing to deploy". Pinned by `tests/unit/deploy-gap.test.ts` (that exact case, in both forms) and `tests/unit/deploy-order.test.ts`.

Behaviour that changes:

- An app that was rolled back is behind main, so the check is red until main is live again. Before this ruling a push that touched the app's own files already deployed main over a rollback; now any push that starts the app's deploy workflow does.
- Every API deploy from a push now needs a healthy accounts Worker that lacks nothing, also when the push did not touch accounts. While accounts is down, or after it was rolled back, the API deploy waits 18 minutes and fails. An urgent API fix is then started by hand (`gh workflow run cf-api-deploy.yml --ref main`), which never waits.

Limits:

- The static sites (company, docs, help, marketing, status) do not say which commit they serve, so the newest successful deploy job counts as live. After a rollback by hand they serve an older build, the check stays green and a push that does not change the site skips it. After such a rollback, start the deploy by hand when the site may go forward again. The deploy's own rollback fails its job and is seen. A version marker on these sites would close this.
- The notifier pages about once a day per open issue, so a second gap inside that time shows only in the issue and the run.
- A `[force-deploy]` push of an unchanged app whose waiting run was replaced is lost, and the check stays green: nothing merged is missing. Start that deploy by hand.

Cost if wrong: a red check and an alert nobody needed, or a rolled-back app that gets main again one push earlier than today; auto-rollback still applies.
