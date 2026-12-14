# Assistant: the failure sentence follows the question's language (2026-12-01)

Must work: an Arabic question asked from an English admin UI that fails (empty answer, provider failure) shows the Arabic failure sentence; an English question from an Arabic UI shows the English one.
Flows exercised: POST `/stores/:storeId/assistant/turn` through the real route and engine with a scripted empty model.
Must NOT change: the vendored engine (it renders its fixed sentences from `ctx.locale`), rule 31, the UI-language fallback when the message has no letters.
Done = route test RED when the route passes the UI locale again, GREEN with the fix (PR body, Mutation check).

## Fix

`questionLocale(text, uiLocale)` in `smart-layer/ai-guard.ts` (same detector as `localeOf`: an Arabic letter = `ar`; otherwise any letter = `en`; no letter = the UI locale). The turn route passes it to `engineFor` instead of `body.locale`, so the engine's `ctx.locale`, system prompt and fixed failure sentences all follow the question.

## Cost if wrong

A mixed message with one Arabic letter is answered in Arabic. Nothing else changes.

## Folded in: English question answered in Arabic (live, api 4a3eb2584 after #1257)

Root cause: `localeOf` read the engine's COMPOSED user message, which appends the retrieved (Arabic) help excerpts and screen titles after the question, so one Arabic letter anywhere made every turn `ar`. Fixes (all in `smart-layer/ai-guard.ts` unless noted):

1. The language is read from the question part only (`questionPart`), and the route passes the turn locale (`questionLocale(body.text)`) into the guard, so it never comes from the UI locale, earlier turns or appended context.
2. Mirror validator: an English question answered mostly in Arabic letters (`isWrongEnglishLanguage`, same letters-only 50% measure) gets ONE strict-English regenerate, then the failure path; the Arabic direction is unchanged.
3. `smart-layer/tidy-segments.ts`: a reply never ends on a dangling lead-in ("اضغط هنا:." left after the engine drops an unresolved citation); applied to the segments the turn route returns.
4. `delivery_rates` returns `total`, `governorates`, `shown`, `notShown`; the tool and the system rule tell the model to take every count from `total`, never from the rows shown (13 vs 173).
5. ANSWER STYLE rule: steps first, no leading Terms-and-Policies pointer when steps exist, finish every sentence. Prompt-level only: not provable without a live model; the verifier re-tests after deploy.
