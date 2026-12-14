# DO-METRICS-1

Ruling DO-METRICS-1 (2026-11-17, taken over from #931 on 2026-12-08) - Operators count per-store Durable Object data through ONE read-only, count-only, allow-listed path, off by default: `GET /admin/do-metrics?names=a,b` answers only while `DO_METRICS_ENABLED=true`, to a super admin with MFA, 10 calls a minute per user, one audit row (`do_metrics.read`) per call. It asks at most 500 stores, 8 at a time, 2 s per store and 20 s per request, with a 60 s cache. A store that fails, times out or is not reached in time is listed in `failed`, never counted as zero. Only numbers come back, never a row or a person.

Figures: `journal_unbalanced`, `journal_unrepaired_in_window` (paid 10 minutes to 72 hours ago, the hourly repair will post them), `journal_unrepaired_stale` (older, a person must look), `push_subscriptions_active`, and the derived `stores_with_push_enabled`. Every later figure is its own PR with its own line here.

How read-only is enforced: the StoreDO SQLite API has no read-only mode (`PRAGMA query_only` and `ATTACH` are refused, and `sql.exec` runs every statement of a multi-statement string; pinned in `apps/api/workers-do/do-readonly-guard.test.ts`). So (1) only a NAME crosses the RPC, the SQL is a constant; (2) a test allows one SELECT per figure, no `;`, no write, DDL or PRAGMA word; (3) an `EXPLAIN QUERY PLAN` test refuses a full table scan; (4) the result must be one integer; (5) a figure that writes throws and rolls back.

Cost if wrong: a slow figure slows each store's Durable Object for a moment while the switch is on. If the repair's rules change and this SQL does not, the two disagree; a test pins the time limits, the candidate rules are tested against seeded orders. Speed on a large store is not measured.
