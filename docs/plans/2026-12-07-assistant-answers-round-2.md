# Assistant answers, round 2 (2026-12-07)

- Must work: the merchant assistant answers the 27 retest questions with the admin's own numbers, in the question's language, with no empty answer, no raw markup, no empty slot and only links from the guide or screen used.
- Flows exercised: customers count, order by number (any spelling), pending orders, product stock, this month vs a named window, order status words (ar + en), coupon how-to, domain how-to, Franco product question, progress in the panel.
- Must NOT change: permissions per role, store scope, answer-only mode, the vendored engine, find_product / price changes / recent changes (another branch), API Worker size budget.
- Done: a model-free check per fault, each red with its fix removed; the 27 questions as cases through the real engine with a scripted model; real-model run only if a key is already permitted.

Root causes (grouped)

1. Tool results are cut at 4,000 characters by the engine and the totals sit after the rows: the model counted rows (customers 9 of 27), lost the total (order), never saw `pagination`. Fix: totals and window first, slim rows.
2. The comparison `previous*` is the equal-length window before the start, not last month; it was handed over unnamed. Fix: `comparedWith` with its own dates and a "not last month" label.
3. Order by number: `get_order` takes a row id and the id check cannot resolve a number. Fix: an `order` argument resolved in this store in any spelling.
4. The engine's claim rail replaces a sentence with an amount that is not backed by a store-data result with a pointer to the plans page; order reads were `untrusted` so their amounts never backed anything (stray plans sentence, missing total). Fix: orders reads carry no shopper text and are `store-data`.
5. Status shown raw (`confirmed`): labels from the admin's own words, ar + en, parity-tested.
6. Empty answer: the empty-slot check read `** **` between two bold spans as an empty slot, so a good coupon answer failed twice and became the empty-answer sentence. Fix: markup removed before the check; a failed answer becomes a plain sentence with the guide link, never an empty reply.
7. Empty slot and wrong chip: the engine's quoted-label rail removes a quoted example domain after the guard checked it; chips are whatever the model cites. Fix: quotes around values removed before the rail; cited screens restricted to the screens and guides used this turn.
8. Franco: help search folds Franco before embedding; language decided once and enforced.
9. Raw `**`: stripped from the final answer and from reloaded history.
