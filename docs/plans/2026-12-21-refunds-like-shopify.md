# REFUND-LIKE-SHOPIFY-1221: partial refunds the Shopify way

Status: PLAN (nothing coded). Money: Ahmad's native approval before merge. Decision: canon DECISIONS.md `REFUND-LIKE-SHOPIFY-1221`.
Author: builder 1, 2026-12-21. Rules in force: M13 (never reject an external money fact), tenant scope in the one query layer,
integer piasters, server recomputes everything, Idempotency-Key on the POST, ar+en copy (Egyptian Arabic), 48 px targets.

## 1. What must work / what must NOT change / done

Must work (admin order page, More, Partial refund):

1. The refund AMOUNT is an editable field, pre-filled from the ticked lines (+ shipping when ticked). The merchant can LOWER it to
   any amount from 1 piaster up to the refundable remaining. The server recomputes and clamps; the client number is a request.
   A refund with NO lines (goodwill amount) is allowed.
2. Shipping is its own line: none / full / typed amount, never more than `shipping paid - shipping already refunded`.
3. New method "Store credit" (`store_credit`, already a REFUND_METHODS value): credits the customer's existing wallet (admin customer
   page "Wallet" card), books the liability, produces the same refund receipt / credit note as today. Guest order: method disabled in
   the dialog with a reason; server refuses `GUEST_STORE_CREDIT` (already exists in `planReturn`).
4. Loyalty clawback is proportional to the AMOUNT refunded: `floor(earned * amountRefunded / orderTotal)`, capped at what is left of the
   earn, spent-points debt branch unchanged (`reverseEarnedPointsPartial` already does this for `kind: 'amount'`).

Must NOT change: whole-order refund and the returns workflow; gateway ("original") refunds still send what was paid; the one refundable
balance (#624, `refundableBalance`); restock rules (REFUND-GATE-1); idempotent replay semantics of `withIdempotencyKey`; the existing
line-only requests (body without `amount`/`shipping`) must behave byte-for-byte as today.

Done = every test in section 8 fails on today's code (run once against `main`) and passes on the branch, CI green, Ahmad approves natively.

## 2. What exists today (read from the code, not assumed)

- Admin: `PartialRefundButton.tsx` + `components/refund/RefundLinesPicker.tsx` (lines + quantity + method Cash / Bank transfer / record only; ORIGINAL when the provider can).
- API: `GET /orders/:id/refund-quote` -> `money.analyticsRefundQuote` (DO `quoteOrderRefund`, `packages/repo/src/do/returns.ts`), `POST /orders/:id/partial-refund` -> `ReturnService.adminPartialRefund` = a merchant-opened `type:'refund'` return (create -> approve -> received -> `ReturnService.complete`).
- DO engine: `planReturn` computes the goods share (pro-rata discount/tax, `allocatePartialReturn`), `store_credit` + wallet feature gives `walletCreditAmount`, guests refused. A PARTIAL return never refunds shipping (only a whole-order return has the D8 delivery-fee choice).
- DO engine: `refundOrder` (`do/refund.ts`) already books AMOUNT-only refunds and `walletCredit` (wallet `refund_credit` entry via `applyWalletEntry` + WALLET-GL-1 journal in the same transaction), enforces the two ceilings (captured, #624 refundable balance, held-back), and calls `reverseEarnedPointsPartial` with `kind:'amount'` when no lines are given. `journalAmountOnlyRefund` books the books side.
- Loyalty today: lines mode = `floor(earned * grossValueOfLines / subtotal)`; amount mode is already proportional to the order total. So item 4 is mostly "send `amount` mode for every admin partial refund".

## 3. Design (smallest change that gives the four behaviours)

One request carries the merchant's INTENT; the server turns it into pennies:

```
POST /stores/:storeId/orders/:orderId/partial-refund      (Idempotency-Key required, as today)
{
  items?:  [{ orderItemId, quantity, restock? }]   // now OPTIONAL (0..100); at least one of items / amount / shipping
  amount?: integer piasters (>=1)                  // the TOTAL to pay back (goods + shipping); absent = the computed figure
  shipping?: { mode: 'full' } | { mode: 'amount', amount: integer piasters >=1 }   // absent = none
  reason: string, refundMethod: REFUND_METHODS
}
```

Server steps (all in `ReturnService.adminPartialRefund`, figures from the DO so one number is shown and enforced):

1. `quote = analyticsRefundQuote({orderId, items})` gives `refundable` (the ONE balance minus held), `shippingRefundable`, goods `estimate`.
2. `goods` = quote estimate for `items` (0 when no lines). `shipFull` = `shippingRefundable`.
   `ship` = none ? 0 : full ? shipFull : min(typed, shipFull) (clamped, never rejected: M13 for a typed value over the cap is a CLAMP and the response says `clamped:true` + the figure used).
3. `computed = goods + ship`. `requested = amount ?? computed`. `final = min(requested, quote.refundable)`; `final < 1` -> 409 `NOTHING_REFUNDABLE`.
   The client amount can only LOWER or equal the ceiling; anything higher is clamped to `refundable`, never rejected.
4. Which engine books it:
   - A. **Lines ticked and `final == goods + ship`** (nothing lowered): the existing return path, unchanged, plus the shipping part (see 5).
   - B. **Anything else** (amount lowered, shipping-only, no lines): a NEW DO op `refundAmountByAdmin` built on `refundOrder({amount|walletCredit, lines?, refundKey})`, in ONE transaction: refund event + payment-side amount, wallet credit when method = store_credit, loyalty amount clawback, refund document. Lines ticked WITH a lowered amount: stock is restocked per ticked line (the lines still left), the money is `final`, and loyalty uses `kind:'amount'`.
5. Shipping refund bookkeeping: new column-free record, derived from the refund events: `shipping_refunded` = SUM of `$.shipping` on `partial_refund` order events + completed return events. `shippingRefundable = max(0, order.shipping - shipping_refunded)`. A typed shipping amount above that is clamped. Whole-order D8 delivery-fee flow keeps its own rule and counts into `shipping_refunded`.
6. Store credit: wallet credit = `final` (the whole amount; no cash leg). The checkout wallet-share split (#1956) is only for gateway refunds and is untouched. Guest = 409 `GUEST_STORE_CREDIT`. `customer_wallet` feature OFF: the method is hidden in the dialog (quote returns `storeCreditAvailable:false, reason`) and the server refuses with a clear code (today's behaviour for the feature-off case is kept).
7. Loyalty: every admin partial refund passes `amount: final` so `reverseEarnedPointsPartial(kind:'amount')` takes `floor(earned * final / order.total)`, capped by what is left of the earn; debt branch untouched; keyed by the refundKey (idempotent).
8. Response adds `{ refundAmount (final), requestedAmount, clamped, shippingRefunded, goodsRefunded, walletAmount }`; `partialRefundBody` stays backwards compatible (new fields only).

## 4. Data model (expand-only; no destructive migration)

Preferred: NO new tables. Refund events (`order_events` `partial_refund`/`partial_restore`) already carry JSON metadata (`amount`, `walletCredit`, `items`, `refundKey`); add `shipping` (piasters of this refund that is delivery fee) and `goods` to that JSON. Return completion events get the same two keys. `shipping_refunded` is a SUM over those, read in the same helper as `refundableBalance` so the dialog and the writer agree. If the review wants a column, it is an expand-only add in the StoreDO migration list (Decision 8), but I do not expect to need one.
Open point to verify first (spike, before coding): whether a return row can exist with zero `return_items` for the goodwill case. If not, B writes the refund event + fiscal refund document WITHOUT a return row (the same way `journalAmountOnlyRefund` callers do) and the order timeline/credit note come from the event. The credit note / receipt generator (`refund-documents.test.ts`) must be fed from the event amount in that case.

## 5. Ledger entries (what the books show)

- Cash / bank transfer / record only: Dr Sales returns (net) + Dr Output VAT (pro-rata, goods only; shipping VAT via `shippingVatOf` when shipping goes back) / Cr Cash-or-bank-or-clearing for `final`. Existing `journalPartialReturn` for case A, `journalAmountOnlyRefund` for case B (amount split net/VAT by the order's own tax ratio, as that function does today).
- Store credit: Dr Sales returns (+ VAT) / Cr Customer wallet liability (the WALLET-GL-1 row written by `applyWalletEntry` in the same transaction). No cash leg. The "Wallet" card on the admin customer page reads `wallet_transactions`, so the `refund_credit` row with `order_id` shows there with no UI change; the liability total on the books page follows the GL row.
- Shipping part: Dr Shipping income (+ its VAT) / same credit leg. Never negative; clamped by `shippingRefundable`.
- Every entry keyed by `refundKey` (the Idempotency-Key derived key) so a replay posts nothing twice.

## 6. Clamps and money rules (the server is the only judge)

- REFUND-AMOUNT-CONFIRM-1223: the clamping and lowering described here apply to card refunds only. For cash, bank, other manual ways and store credit the server records only the figure the merchant confirmed, refuses a figure above the cap, and refuses ticked lines below what is due for their goods.
- All integers, `Number.isSafeInteger`, >= 1. Client `amount`/`shipping.amount` are requests; the stored figure is `final`.
- `final <= quote.refundable` (one balance across card, InstaPay, store credit, wallet give-backs, cash; held-back excluded). Racing partials: the ceiling is re-checked INSIDE the DO transaction (already how `refundOrder` works), so two requests at the boundary cannot both win; the loser gets `REFUND_EXCEEDS_ORDER` with the figures (this is a merchant-booked refund, not an external fact: an external fact, e.g. a provider webhook refund, is still recorded in full and flagged for review, M13).
- Shipping: `ship <= order.shipping - shipping_refunded`; goods part `<= goods estimate`; amount may be LOWER than `goods + ship`, never higher than `refundable`.
- Gateway ("original") method: amount sent to the provider = `final` (provider adapters already take an explicit amount, `refund-explicit-amount.test.ts`); capped by the provider-refundable share; wallet share rule untouched.
- Tenant scope: every new read/write goes through the existing DO `moneyOp` layer with `storeId` bound; the new op takes `storeId` from the DO binding like its siblings. No Postgres path (DO stores only; retired path keeps `RETURNS_NEED_DO_STORE`).

## 7. UI (admin, ar + en, Egyptian Arabic)

- `PartialRefundButton.tsx`: add an amount input (EGP, 2 dp, converted to piasters on submit, pre-filled from `quote.estimate + shipping`), shipping control (None / Full `X EGP` / Custom amount), method list adds "Store credit" (`رصيد في المحفظة`), disabled with reason for a guest or feature off. Under the field: "Up to X EGP can still be refunded" (from the quote). Submitting a number above the cap shows the clamp note instead of an error.
- Quote endpoint: `refund-quote` returns `shippingRefundable`, `storeCreditAvailable`, and for the typed amount `final`/`clamped` preview (read-only; same helper as the writer).
- All new controls and buttons `min-height: 48px` (one-handed merchant flow); extend `PartialRefundButton.layout.test.ts`. Strings in `apps/admin/src/i18n/messages/{en,ar}.json` (valid JSON, no duplicate keys); Arabic is full sentences ("اكتب المبلغ اللي هيرجع للعميل"), not word-for-word.

## 8. Tests (workerd + D1/DO first, failing before the change)

New `apps/api/workers-do/refund-like-shopify.test.ts` (real StoreDO, seed like `admin-partial-refund.test.ts`) plus unit/UI tests:

1. amount clamp: request 999999 on a 25650 order -> stored `final == refundable`, response `clamped`; request below the lines figure -> stored exactly the lowered amount.
2. line-less goodwill amount: no `items`, amount 5000 -> refund booked, no stock change, loyalty clawed back proportionally.
3. shipping cap: typed shipping > shipping paid -> clamped; a second refund can only take the remaining shipping; full shipping then another shipping request -> 0 left.
4. store credit: wallet `refund_credit` row for `final`, balance up, GL liability row in the same transaction, credit note total == `final`; guest order -> `GUEST_STORE_CREDIT`; feature off -> refused code.
5. proportional loyalty clawback: amount 6000 of a 25650 order with earn 100 -> `floor(100*6000/25650)` points; capped at what is left after two partials; spent-points debt case unchanged.
6. idempotent replay: same key twice -> one refund, second answer `replayed:true`, no second wallet/loyalty/journal write; key reused with a different body -> refused.
7. two-store scope: refund on store A cannot read/credit store B's order/wallet; removing the scope makes the test fail.
8. race: two concurrent refunds that together exceed refundable -> exactly one wins (`REFUND_EXCEEDS_ORDER` for the other).
9. backwards compat: the existing `admin-partial-refund.test.ts` stays green unmodified.
10. admin UI tests: amount pre-fill from lines, lowering, shipping modes, store credit disabled for a guest with the reason, 48 px targets, ar + en keys present and equal.
    Mutation proof: for each of 1, 3, 4, 5 run once against `main` (or with the clamp/cap/clawback removed) and show it fails; recorded in the PR body "Mutation check".

## 9. Rollout and risk

- Draft PR, label `needs-ahmad` is the controller's; no deploy from here. Behind no flag: line-only requests are unchanged, the new fields are optional.
- Cost-if-wrong: a clamp bug could over-refund (money out): hence the in-DO re-check of the ceiling and the race test; an under-booked liability shows on the books page reconciliation (`refund-reconcile`), which gets a case for amount-only wallet credits.
- Not verified until built: the zero-`return_items` question (section 4), credit note generation from an amount-only event, and the exact books accounts for shipping income (read `partial-return-posting.ts` before touching).

## 11. Decisions made while building (these replace the open points above)

- Zero-item return row: NOT possible (`returnCreate` refuses `NO_ITEMS`). So an amount-sized refund has NO return row. One fiscal document per refund is kept by the existing amount-only pipeline: `refundBook` (event `partial_refund_recorded`, key `refund:adm-<idempotency key>`) then the `order/refunded` event with `amountOnly: true`, which issues ONE `fiscalRefund` keyed on the same key and books `journalAmountOnlyRefund`.
- Which path books what: ticked lines with no typed amount and no delivery fee = the unchanged return path (return number, restock, one document keyed on the return id). Anything else (a typed amount, delivery fee, no lines) = the amount path (no restock; the dialog says so). The request alone picks the path, so a retry cannot change paths. A retry of a booked amount refund is answered from its booking; a card refund holds its delivery fee before the provider call and never reverses the order. The figure is decided by `lib/refund-sizing.ts` (pure, unit-tested).
- Store credit on the amount path: `walletCredit` only (wallet `refund_credit` row under `return-credit:<key>`); the books credit 2150 (the wallet liability), never the cash account (`postAmountOnlyRefundJournal` reads the method from the refund's own event). Guest = `GUEST_STORE_CREDIT`, wallet feature off = `STORE_CREDIT_OFF`.
- Original payment with a changed amount: the clamped figure goes through `PaymentService.refund` as an item-level refund. It never reverses the order, also when the provider's confirmation arrives before, or instead of, its answer. A delivery-fee part is held before the call and counted in `shippingRefunded`; it is released when the provider claim is released.
- Loyalty: both paths claw back by AMOUNT (`loyaltyAmount` on the partial-return path; amount mode on the amount path); the whole-order "take what is left" rule is kept when a refund takes the last unit.
- Not built / not verified: customer notification for an amount refund (off, like a provider-dashboard refund); the admin customer-page Wallet card should show the new `refund_credit` row with no UI change (not browser-checked); `replayRefundJournals` now reads `walletCredit` so a repair replays an amount-only store credit.

## 10. Files expected to change

`apps/api/src/routes/order.routes.ts` (schema, route), `apps/api/src/services/return.service.ts` (`adminPartialRefund`), `apps/api/src/lib/partial-refund-response.ts`, `packages/repo/src/do/returns.ts` (quote: `shippingRefundable`, preview) + `do/refund.ts`/`do/money-ops.ts` (op `refundAmountByAdmin`), `apps/api/src/lib/repo-factory.ts` (typing), admin `PartialRefundButton.tsx`, `RefundLinesPicker.tsx`, i18n ar/en, tests above.
