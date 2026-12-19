# COST PR-4: neuron meter and monthly AI allowance per plan (register row COST 3)

CORRECTION (Ahmad's coordinator, 2026-12-17): the LEDGER COMES FIRST, the cap later. Step 1 builds only the measuring: one `ai_call_meter` row per Workers AI call (input and output tokens, model, outcome, neurons as calculated, rate version) and a read-only super-admin report (`GET /admin/super-admin/ai-neuron-report`, month to date, per store and per plan, median, highest, unknown-token calls apart). Allowance, warnings, upgrade card and every refusal below stay UNBUILT until a real month of rows has been read and Ahmad has chosen the numbers (COST-LIMITS-1216: about 3x the median store). Where this plan says "counter in the same call as the reservation" or "the meter reads the month before the call", read it as a LATER step, after the ledger. The ledger write adds ONE platform D1 insert per model call (so an assistant turn with 3 model calls writes 3 rows, a receipt read 1, an embedding batch 1), detached from the answer (`waitUntil`) and swallowing its own errors, and NO Durable Object call. The month is the Cairo calendar month unless Ahmad says otherwise. Models that return no token count (the embedding model `bge-m3` reports none) store NULL tokens, and their neurons are counted as unknown, never as 0. The rates come from Cloudflare's published pricing page (URL and date in `lib/ai/neuron-rates.ts`), not from `cost.ts`.

Status: PLAN ONLY for everything except step 1 (above). Base: `feat/cost-neuron-meter-1217`, on top of COST-LIMITS PR-1 (#1530, daily token budget with in-flight reservation).

## What must work

A monthly AI allowance per plan, counted in Cloudflare neurons, with a warning at 80 % and again at 100 %, an upgrade card like the orders one, and a storefront that never breaks. Neurons are the unit Cloudflare bills Workers AI in, so the allowance bounds the bill: worst case per month = stores x plan allowance, and it is reportable per plan.

## Where neurons come from, per model (measured, not guessed)

Workers AI replies carry token counts, not neurons. A neuron figure per call is `tokens x rate(model)`, so the build needs a pinned rate table, and the table must be calibrated against what Cloudflare actually bills.

- Models in use (from `smart-layer/models.ts` and the readers): `glm-5.3` (assistant answer + plan, the large majority of spend), `gpt-oss-120b` (template, judge), `gemma-4-26b-a4b` (classifier), `mistral-small-3.1-24b` (tax and InstaPay receipt readers), `bge-m3` (search embeddings). Gemini Flash Lite (content features) is billed in dollars by Google and is NOT a neuron cost: it stays under the request caps.
- Rates: read each model's per-million input and output neuron rate from Cloudflare's published pricing at build time and pin them in `lib/ai/cost/cost.ts` with the date. Not typed from memory in this plan.
- Calibration (step 0, before choosing numbers): one day of real traffic. Sum `ai_usage` input and output tokens per model, compute neurons with the table, compare with the account's neurons per model for the same day in the Cloudflare dashboard (GraphQL `aiInferenceAdaptive`). Accept the table only if the two agree within 10 %; otherwise scale each rate by the measured ratio.
- `ai_usage` today keeps output tokens only for the assistant and records 0 input tokens on some rows. The meter needs input tokens too: the assistant meter already sees `usage.prompt_tokens` per call (ai-guard `runInTime`), so it records them.

## One cap system, not three

Today there are request caps (platform 1800/day and 54,000/month, store 150/day, trial pool) and the assistant's daily token budget (200,000 output tokens). The neuron allowance must not become a third independent number a merchant has to understand.

- Merchant-facing: ONE meter, "AI this month", shown as a percentage of the plan allowance. It is the only limit with an upgrade card.
- The request caps stay as abuse and burst guards (platform and store daily); they are not shown as plan limits and do not change.
- The daily assistant token budget stays as the per-day brake inside the month (it protects against one runaway day); the neuron meter is the monthly total over ALL neuron-billed features.
- Order of checks per AI request: plan gate, request caps (existing), monthly neurons (new), then the call. The assistant keeps the in-flight reservation: it reserves an estimated neuron slice with the token slice (same counter, same expiry), so parallel turns cannot pass the month's line together.

## Extra work per AI request

- Before: one read of the store's month-to-date neurons. Kept in the same Durable Object counter family as the reservation (a monthly key per store, expiring after the month), so it is the same single call as the reservation, not an extra one for the assistant. Other features pay one counter read (one DO call, about one trip).
- After: one increment of the counter by the measured neurons (one call), in the same `finalize` that writes `ai_usage`; plus one durable row per call into `ai_usage` (a `neurons` column, expand-only migration) so the counter can be rebuilt from the ledger if it is lost.
- Fail-open on the counter (a counter outage must not stop AI that the ledger and request caps already bound), with a short deadline like the reservation has.
- Warnings: crossing 80 % and 100 % is detected at the increment; one notification each per store per month (idempotent key `neuron-warn:<store>:<month>:<80|100>`), through the existing notification service.

## At 100 %, per feature (storefront never breaks)

- Assistant: refused with a friendly message and the upgrade link (no model call). Egyptian Arabic + English, like the daily-limit sentence.
- Merchant AI buttons (product text, SEO, descriptions, bulk sweeps): the button answers with the same message; a bulk sweep stops at the item in flight and reports how many it finished.
- Receipt and tax readers: fall back to manual entry (the merchant types the figures); an order is never blocked.
- Search embeddings: new products are indexed later (queued), existing search keeps working; keyword search always works.
- Storefront, checkout, orders, payments: no AI call is on their critical path and none is added.
- A platform-wide monthly neuron ceiling from env (above every plan) is the kill-switch for a bug: past it, merchant AI is refused for everyone with the generic message and an alert.

## Numbers Ahmad must choose (with recommendation)

1. Monthly allowance per plan (Free/trial, Basic, Growth, Business). Recommendation: set each to 3x the measured median store's month for that plan after step 0, and never below what the median needs at its 80 % line. No number is proposed here because no per-store neuron data exists yet.
2. Warning lines. Recommendation: 80 % and 100 % as asked.
3. At 100 %: hard stop (recommended) or a small overage grace of 10 % for Business only (not recommended at first launch).
4. Month boundary: calendar month in Cairo time (recommended, matches the merchant's invoice) or UTC.
5. Platform ceiling in neurons per month. Recommendation: the account budget Ahmad is willing to pay, with the 80 % line alerting him by Telegram.
6. Do add-ons (AI top-ups, already sold per day in `addon-catalog`) add neurons? Recommendation: yes, top-ups add to the month's allowance so one unit exists; the daily request caps stay as they are.

## Test list (each must fail when the thing it guards is removed)

- Rate table: every model in `models.ts` and the readers has a rate; a model without one throws in the build test.
- Calibration fixture: a recorded set of per-call token counts gives the expected neurons per model.
- 80 %: exactly one warning at the crossing, none on later calls, a second warning at 100 %, none again in the same month; a new month resets.
- 100 %: the next assistant turn and the next AI button are refused with the plan message and make no model call; the storefront, checkout and order routes answer normally for the same store.
- Parallel assistant turns at the edge of the allowance exceed it by at most one turn's reservation.
- Two stores: store B is unaffected by store A at 100 % (tenant scope).
- Counter down or stuck: AI continues on the request caps, with a logged warning.
- A lost counter is rebuilt from `ai_usage` and agrees with it.
- Platform ceiling: past it, every store is refused and one alert is sent.
- Upgrade card: renders at 80 % (amber) and 100 % (red tone), links to billing, both languages, tap targets 44 px; the PlanLimitNotice suite covers the new meter key.
- `plan-caps-report` shows the AI neuron column; `store-usage-snapshot` carries month-to-date neurons.
- Migration is expand-only (a new nullable `neurons` column, no backfill needed).

## Open questions for Ahmad

Items 1, 3, 4, 5 above, plus: may the plan read the real month of Cloudflare neuron data (read-only dashboard query) as step 0? No production write key is involved.

## Prompt caching (check only, nothing built)

Cloudflare lists a cached input price only for glm-5.3: 23,636 neurons per M against 127,273 (about 81 % off the cached part). Sources: the glm-5.3 model page (price row) and workers-ai/features/prompt-caching, read 2026-12-17.

What the docs say: caching is a prefix match from the first token (one different token ends the match); `x-session-affinity` with a session id routes the calls of one session to the same model instance, which makes a hit likely but does not guarantee one; a Worker binding passes it as `env.AI.run(model, input, { extraHeaders: { "x-session-affinity": "<id>" } })`; inputs must be "sufficiently large". Not documented: the minimum size, the exact usage field for cached tokens, and whether `prompt_tokens` already includes them. glm-5.3 has a listed cached price but no description of caching on its page: priced, not described. The meter reads `usage.prompt_tokens_details.cached_tokens` (or `cached_tokens`), stores it as null when absent, and calculates at the normal rate with a mark, so the figure is never too low.

Today: the fixed system prompt comes first (`buildSystemPrompt`: version tag, common rules, register line; per language). Everything that changes per request sits after it, in the last user message (help hits, screens, attached context); the conversation history sits before that, so it is a stable prefix inside one conversation. Two things work against a hit: the language rule is appended to the END of the system message and takes three forms across calls (`withLanguage` in `ai-guard.ts`), and we send no session header. We cannot say today whether any assistant call gets cached input; the new `cached_input_tokens` column answers it from real replies.

What would have to change: send one session id per conversation as the header (prepared on `feat/assistant-session-affinity-1217`; it ships only after the meter has a day of "before" numbers), and put the language rule after the history (or in the user message) so the system message is identical across calls. Expected saving: not knowable before the meter shows real cached tokens; the ceiling is about 81 % of the cached part of the input cost, and the floor is zero (prompt under the minimum size, or no hits). Risk: moving the language rule changes how the model weighs it (a quality and Arabic-register regression); needs the existing language-check tests and an Arabic spot check before it ships.

## Not verified

No live neuron figures, no Cloudflare per-model rates, and no per-store usage were read to write this plan; every number it leaves open depends on step 0.
