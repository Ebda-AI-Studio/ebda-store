# Store Assistant premium Workers AI admission

This protects the discretionary GLM-5.3 lane of **Ebda Store Assistant**. It is
not a Workers AI account quota or a merchant plan cap. It does not gate
checkout, receipts and tax documents, search embeddings or the separate Ebda
Chat product. Store Assistant's existing entitlement, safety and turn limits
are unchanged. Existing GPT-OSS helper and Gemma classifier routes aren't in
this premium lane. A new provider model needs an explicit decision before
it can dispatch in enforce mode.

## Rollout

- **Dark by default.** Leave `STORE_PREMIUM_AI_BUDGET_MODE` unset or `off`.
  No numbers are set or inferred. The binding and SQLite migration can ship
  without affecting requests.
- Configure explicit positive integer daily budgets in milli-neurons:
  `STORE_PREMIUM_AI_PLATFORM_DAILY_MILLI_NEURONS` and
  `STORE_PREMIUM_AI_STORE_DAILY_MILLI_NEURONS`. A milli-neuron is a
  thousandth of one neuron. Choose them after measuring impact using the
  current [Cloudflare rates](https://developers.cloudflare.com/workers-ai/platform/pricing/)
  and the [GLM-5.3 input/output bounds](https://developers.cloudflare.com/workers-ai/models/glm-5.3/).
- Set mode `shadow` in a non-production environment first, compare
  `store_premium_ai_shadow` estimates/refusals with existing `ai_call_meter`
  and provider usage, and review capacity lost to rounding and fixed shards.
  Shadow uses separate storage and leaves provider requests unchanged.
- Before enforce, verify the approved configuration on all Worker versions
  and that the shard and per-store caps support at least one worst-case
  request. Shadow is not enforcement and does not count toward enforce.
  Enable only after review and at a new UTC accounting window; do not
  gradually roll differing enforcement configurations or edit budgets
  while live in a budget window. Turning enforcement off removes the cap;
  stop the premium lane with the existing Store Assistant kill switch if
  a hard-cap incident requires a rollback.

## What is guaranteed and what is conservative

- Account-wide allowance allocated into eight fixed shards in this single
  environment; stores stay on one shard. Each claim atomically checks and
  debits the store and its shard. Unused share on another shard is not lent.
- Full documented GLM context bound is charged as input, with no caching
  discount, plus the explicit completion cap. The call uses the documented
  completion bound rather than relying on provider defaults.
- Every admitted provider attempt consumes its upper bound for the UTC
  admission day, including retries. Duplicate claim IDs never reauthorize.
  The only give-back is the settle-down below. Timeouts, missing usage,
  failed calls and response loss never re-open the allowance.
- **Settle-down (shipped after the first slice).** After a successful
  premium call whose reply carries whole-number `prompt_tokens` and
  `completion_tokens` (both at least 1, no error marker), the claim is
  settled in integer milli-neurons at the real input tokens (cached input
  at the normal rate) plus the reserved completion cap, rounded up. Output
  is never refunded: the docs do not say whether `completion_tokens`
  includes reasoning tokens, so only unused input is given back. Store and shard counters drop by the same
  `reserved - actual`, once per claim id (first settle wins), never below
  zero, never by more than the reservation. Usage above the reservation is
  clamped (nothing returned) and logged as `store_premium_ai_over_reservation`
  at error level. A settle from another UTC day, or after the shard's day
  closed, is ignored. Same in shadow and enforce lanes.
- The existing reporting meter is independent. The full-context reservation costs about
  134,000 neurons for a 1,200-token completion cap, not an expected bill.
  Adopting a useful enforcement budget requires calibration and a more
  precise, defensible quote where possible. The first settlement follow-up is
  an idempotent refund of excess reservation only with trusted same-attempt
  provider billable usage. Never refund missing, timed-out or ambiguous
  usage; do not conflate estimates with the provider invoice.
- The layer is not an account-wide or monthly billing limit. Keep independent
  billing alerts. Reassess the allowlist, fixed shards and rates before changing
  models or pricing. The cap is independent of non-premium spending.
