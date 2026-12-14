# Affiliate credit: send the consented ref with the order

Defect (QA store, order ORD-TPC74B-A8AV6): `?ref=` sets the cookie and the click answers 200, but the referral stays `clicked`: the order never carried the code.

Two drops: (1) the storefront never sent `affiliateRef` (`CreateOrderData`, `CheckoutClient` createOrder call); (2) `POST /public/orders` passed `undefined` as the referral code and the order schema would have stripped the field (only the authenticated `POST /stores/:id/orders` read it, and the storefront does not use it).

Stacked on #1225 (Ruling CONSENT-AFFILIATE-1: cookie only after Accept; code kept in memory until Accept, written at Accept).

## Design

- Web: `consentedAffiliateRef()` in `lib/affiliate-referral.ts` returns the `affiliate_ref` cookie only while the consent cookie says Accept; `CheckoutClient` passes it on createOrder only (not on the quote).
- API: `affiliateRefFromBody` reads `affiliateRef` outside the order schema (malformed = no code, never a 400) and passes it to `OrderService.create`. `linkOrderToReferral` now also requires THIS store's affiliate for the code to be `approved` and the referral to be that affiliate's.
- Unchanged by design: window (`cookieExpiresAt`), conditional claim (idempotent), commission at `delivered`, reversal on refund. The commission base changed under Ruling AFFILIATE-BASE-1 (2026-12-01): `round((subtotal - discount) x rate / 100)`, the goods after discounts, NOT `order.total` (shipping, COD fee, a payment link's custom fee and tax on top are excluded; tax-inclusive prices stay as charged). One shared helper, `affiliateCommissionMinor`, serves the Postgres branch and the StoreDO op; the reversal reads the stored commission, so it is on the same base. No self-referral rule exists (follow-up, not invented here).

## Done when

workerd test through HTTP: Accept -> converted -> delivered pays the server amount once; no ref / made-up / malformed / other-store / suspended -> order placed, nobody credited; same code in two stores moves one; duplicate + concurrent -> one link.
