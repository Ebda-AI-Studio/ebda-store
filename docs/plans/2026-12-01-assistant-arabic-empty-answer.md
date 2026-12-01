# Assistant: Arabic questions come back "empty answer" (2026-12-01)

Must work: an Arabic question, and an Arabic money-related request, in the merchant assistant get an answer (or a proper hand-off) instead of the empty-answer message.
Flows exercised: `runTurn` (vendored engine) -> `storeAdapter().ai` -> Workers AI binding, with a stubbed binding on workerd.
Must NOT change: vendored engine files (foundation.lock.json hashes), rule 31 (an empty reply is a failure, never an answer), tools/step-up/handoff rails.
Done = RED on main's code, GREEN on the fix, both logged.

## Root cause (code evidence)

- Models (`foundation/smart-layer/models.ts`): answer + plan = `@cf/zai-org/glm-5.3`, a reasoning model that cannot switch reasoning off (default level max).
- `WorkersAiProvider.complete` sends `{messages, tools, max_tokens, temperature}`: no `reasoning_effort`. `BUDGET.outputTokens = 700` caps every model call.
- Arabic prompts tokenize longer and the Arabic system prompt + 15 offered tools make the model think longer, so max reasoning eats all 700 tokens: no content, no tool call -> `rails.emptyModel` -> status `limited` "empty answer". Same class as ebda-whatsapp 2026-11-23 (outputTokens 700 = maxTokens 700), fixed there by `withLowReasoning` on the binding.
- The money request is a tool turn on the plan model with the full tool list: same call path, same cause (cannot confirm without production logs; the audit row's `rails.emptyModel` + `outputTokens` would show it).

## Fix

One shared binding wrapper `apps/api/src/smart-layer/ai-guard.ts`, applied in `storeAdapter` (the only place the engine reaches Workers AI; vendored files stay untouched):

1. GLM models: explicit `reasoning_effort: 'low'` unless set; `max_tokens` floored at 2000.
2. Empty result (no text after think-strip, no tool call): log `assistant_model_empty` (model, maxTokens, outputTokens, effort, locale; no bodies) and ONE retry that changes the request (raised cap 4000 and `low` effort). A second empty result is returned as is: the engine turns it into the failure message.

## Sweep

All Workers AI call sites in apps/api/src listed in the PR.

## Tests

`apps/api/workers-do/assistant-ai-guard.test.ts` (workerd): Arabic question, empty-then-retry, money request.

## Sweep of Workers AI call sites (apps/api/src)

| Site                                          | Model                                         | Reasoning model? | Effort set                                                      | Cap                           |
| --------------------------------------------- | --------------------------------------------- | ---------------- | --------------------------------------------------------------- | ----------------------------- |
| smart-layer/adapter.ts (engine answer + plan) | glm-5.3                                       | yes              | NOW 'low' via ai-guard                                          | 700 -> floor 2000, retry 4000 |
| engine classifier (loop.ts makeClassifier)    | gemma-4-26b-a4b-it                            | no               | n/a                                                             | 60 (retry 120 on empty)       |
| engine template/judge models                  | gpt-oss-120b                                  | yes              | not called by the store (engine uses answer/plan/classify only) | n/a                           |
| lib/ai/tax-document-reader.ts                 | mistral-small-3.1-24b (env override possible) | no               | n/a                                                             | 300                           |
| lib/ai/instapay-receipt-reader.ts             | mistral-small-3.1-24b (env override possible) | no               | n/a                                                             | 300                           |
| lib/search/embedding-provider.ts              | bge-m3 (embeddings)                           | no               | n/a                                                             | n/a                           |

`ai.service.ts` uses Gemini, not Workers AI.

## Cost if wrong

Worst case per turn = 7 model calls x (2000 + 4000 retry) = 42,000 output tokens (before: 7 x 700 = 4,900). Realistic: 'low' effort uses far fewer tokens than max, and the retry fires only on an empty reply.

## Not fixable here (follow-up)

The vendored engine has no refund/dispute lexicon in `handoffReason`: a money-action request reaches the model. With the model working it answers; if it still returns empty twice, the merchant sees the honest empty-answer failure message, not a hand-off. A hand-off for refund/dispute wording belongs in ebda-foundation (hash-locked here).
