# COST-STATUS-MEMO-1

> Section: COST-LIMITS-1216 DO calls per request (2026-12-17)

**Ruling COST-STATUS-MEMO-1 - the store status generation is memoised for 1 second per isolate; this reverses the "read fresh on
every hit" part of NZ-D1.** Authority: controller ruling (reversible). The cost-limits plan
(`business/ebda/audits/2026-12-16-cost-limits-plan.md`, finding B.4 and the PR-2 file list) PROPOSES "memoise status gen 1-2 s" to
save a Durable Object call on every anonymous storefront API hit; it does not mention NZ-D1 and records no approval of the
reversal, so it is cited only for the proposal. Its decision 4 (keep auth revocation exact) is unrelated and is kept: nothing about
the jti denylist or the token version is memoised.

What is read from the memo: the generation `public:store:resolve:<host>` when an anonymous storefront cache HIT is validated
(`readEdgeGensForHit` in `apps/api/src/lib/edge-gens.ts`, `EDGE_STATUS_GEN_MEMO_MS` = 1000 in `lib/edge-gens-memo.ts`).

What always reads fresh: a cache FILL (`captureEdgeSnapshot`) and the fill-race guard; checkout, cart and order creation; every
authenticated call (the store is read live); the write path (suspension, domain change and every other generation bump drop the memo
in the isolate that took the write, at once, via `dropEdgeGensMemo`). Auth revocation is not memoised.

Limit: a remembered value lasts 1 s per isolate (the other generations keep their 2 s window), measured from the moment its read
STARTED. A hit also joins a status read that is already in flight (a shared flight), and a read has a 2.5 s deadline. So the real
bound on how old an answer can be is the larger of 1 s and that read's round trip, up to 2.5 s: if a read is answered just before a
suspension but the reply is slow, hits arriving after the suspension join it and accept the old value. On main each hit started its own
read. Test: `tests/unit/edge-gens-sharding.test.ts` serves at
999 ms and reads again at 1001 ms, so a longer constant fails.

Cost if wrong: a just-suspended or re-pointed store can still be served from the edge cache by another data-centre isolate for up to
the larger of 1 s and one status read (2.5 s deadline) (NZ-D1 already accepts up to 60 s of cross-colo KV lag on storefront reads); nothing is charged or ordered from the memo, since
checkout reads the store live. Turning it off is one constant (set it to 0).
