# Assistant: the failure sentence follows the question's language (2026-12-01)

Must work: an Arabic question asked from an English admin UI that fails (empty answer, provider failure) shows the Arabic failure sentence; an English question from an Arabic UI shows the English one.
Flows exercised: POST `/stores/:storeId/assistant/turn` through the real route and engine with a scripted empty model.
Must NOT change: the vendored engine (it renders its fixed sentences from `ctx.locale`), rule 31, the UI-language fallback when the message has no letters.
Done = route test RED when the route passes the UI locale again, GREEN with the fix (PR body, Mutation check).

## Fix

`questionLocale(text, uiLocale)` in `smart-layer/ai-guard.ts` (same detector as `localeOf`: an Arabic letter = `ar`; otherwise any letter = `en`; no letter = the UI locale). The turn route passes it to `engineFor` instead of `body.locale`, so the engine's `ctx.locale`, system prompt and fixed failure sentences all follow the question.

## Cost if wrong

A mixed message with one Arabic letter is answered in Arabic. Nothing else changes.
