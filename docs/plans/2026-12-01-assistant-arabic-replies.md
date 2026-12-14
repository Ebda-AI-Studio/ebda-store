# Assistant: reply in the merchant's language, ground shipping prices (2026-12-01)

Must work: an Arabic how-to gets an Egyptian Arabic answer, an English one gets English; "how do I change the shipping price" reads the store's real delivery rates and points at the shipping screen; an empty completion from ANY model (including `max_tokens: 0`) gets one real retry.
Flows exercised: `runTurn` -> `storeAdapter().ai` (`ai-guard.ts`) -> stubbed Workers AI binding, on workerd (guard) and node (full adapter, tool).
Must NOT change: vendored engine files (foundation.lock.json), rule 31 (empty reply = failure), D09-054 (inbound text is data, output validated), the classifier call.
Done = each new test RED when its fix is reverted, GREEN on the branch (PR body, Mutation check).

## Design

1. Language: the existing detector (`localeOf` in ai-guard.ts: Arabic letter in the LAST user message = `ar`) appends a REPLY LANGUAGE rule to the system message of every answer call. Calls whose system prompt says "JSON only" (the classifier) are exempt.
2. Validation (Arabic only): an answer with no tool call is wrong when Arabic letters are under `ARABIC_SHARE_MIN` = 50% of Arabic + Latin letters (letters only; code spans, `[[...]]` citations, links and URLs are dropped first; under `MIN_LETTERS` = 8 letters it is not judged). Wrong -> ONE regenerate per turn with a CRITICAL instruction; still wrong -> an empty reply, which the engine renders as its failure message. An English answer is never shown to an Arabic question.
3. Grounding: new free read tool `delivery_rates` (capability `shipping.rates-read`, free; the editable one `shipping.zones-rates` is `preview`, and a free tool on a stricter capability is dropped by the engine). It reads `ShippingService.listAreaRates(storeId)` (store-scoped) and returns fee and free-shipping threshold in EGP per governorate/area. The shipping help article now states where the price lives (`/stores/:id/shipping`) and its appPath is that screen, not `/stores`.
4. Empty retry: a non-reasoning model that returned empty on `max_tokens` 0/unset is retried with 1200 tokens (it was 0 x 2 = 0).

## Cost if wrong

Language regenerate: at most one extra model call per turn (<= 1200-4000 output tokens). The check can only turn an English reply to an Arabic question into the existing failure message.
