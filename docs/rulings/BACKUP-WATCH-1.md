# BACKUP-WATCH-1

**Ruling BACKUP-WATCH-1 (2026-12-08) - the age of the stored backup is watched from Cloudflare, not from GitHub.** `cf-backup.yml` had one start a day at 02:17 UTC. GitHub started it at 10:24, 11:35 and 19:19 and not at all on 2026-12-02, and a run that never starts cannot page anyone.

1. The status Worker reads the backup bucket once an hour and pages when the newest complete set is over 26 hours old, missing, or unreadable twice in a row, again once a day while that lasts, and once when it is good again (`apps/status/src/backup-watch.ts`). It looks at the manifest and at the size of every object it names, never at a run status. The state moves on only after Telegram accepted the message, so neither a refused message nor a failed read can lose the all-clear. The deploy of the status Worker stops when one of its two Telegram secrets is missing (names only), because the alarm would be silent.
2. `cf-backup.yml` has eight slots a day; the script skips the databases unless today has no complete set (the same test as the alarm's, object sizes included) or it is 12 hours old. Doubt means "take one".
3. The restore drill runs Monday and Thursday. It keeps having no production access: the backup job notes its last pass in `cf/drill.json`, and the same watch pages after 8 days.

Not done: starting the workflow from a Worker cron. That needs a GitHub token with "Actions: write" on this repository stored as a Worker secret, a new key (a fine-grained token for this one repository, or a GitHub App installation). It can be added later without changing the above.

Enforced by: `apps/status/test/backup-watch.test.ts`, `tests/unit/ops/cf-backup.test.ts` ("many slots a day"), `tests/unit/status-deploy-secrets.test.ts`.

Cost if wrong: one message too many when GitHub drops every slot for a day (which is then true: there is no fresh backup), and up to one extra database export a day. The status Worker can technically write to the bucket it watches, because R2 bindings have no read-only form; its type and code use list and get only.
