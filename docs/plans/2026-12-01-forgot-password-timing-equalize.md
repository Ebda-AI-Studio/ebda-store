# Forgot-password: a fixed minimum response time (register row 765, second part)

## Four lines

- Must work: POST /auth/forgot-password answers a found account and an unknown address with no server-time difference a caller can measure.
- Flows exercised: the route chain (clock middleware then handler) with a found path 115 ms slower than the unknown path; floor on and off.
- Must NOT change: the response body and status, the audit row for a found account (still after the response), the limiters, the 400 for a missing email, the demo-store refusal.
- Done: the new test is red when the floor is removed (mutation), green with it; numbers before and after in the PR.

## Finding

After #1260 the platform path (no store, Postgres removed) does the same work for a found and an unknown address: it hands the address to the identity service in `waitUntil` and answers. So the ~690 ms live gap (found ~975 ms, unknown median ~1668 ms) does not come from the service code. The probe compared ONE reused address (warm per-address limiter state in the AuthState shard) against fresh addresses (a cold shard per new key): that confound alone predicts a gap of this size, and cannot be separated from a real difference without server-side timing per request. The DO customer path (`CustomerAuthFlows.requestReset`) does a token issue before answering and is a real, larger difference; it is not deployed yet (store#1263) and is covered by the same floor.

## Fix

`lib/min-response-time.ts`: the response clock starts in a first middleware (before the limiters, which are part of the difference); the generic answer is held until `FORGOT_PASSWORD_MIN_MS` (2000 ms) since then. The ruling suggested ~1.2 s, but the measured unknown tail is ~1.7 s and a floor below the tail leaves the tail visible, so the floor is 2 s. The wait is a timer (I/O time, not CPU). Work slower than the floor is not cut short, so a tail above 2 s stays visible (to be re-measured live after deploy).

Also held: a limiter's own 429 (the clock middleware defers `json`/`send` while the status is 429; a refusal that arrives early for a limited address must not tell a caller anything) and the generic 200 of the demo-guard failure path (an unresolvable store id answered faster than the rest: seen on workerd). Cost: a flooded caller's refused requests each hold a timer for 2 s (I/O wait, no CPU).

## Tests

`tests/unit/forgot-password-min-time.test.ts`: control (floor off: found visibly slower), floor on (no sample under the floor, medians within 25 ms), slower work not cut short. `forgot-password-timing.test.ts` sets the floor to 0 (it tests the audit write).
`apps/api/workers-test/forgot-password-floor.test.ts` (workerd, M11): found DO customer, unknown address on that store, store-less address all >= floor with the same body; a real limiter 429 >= floor. Mutations: removing the holds turns 2 of 3 red, neutering the 429 hold turns the 429 case red.
