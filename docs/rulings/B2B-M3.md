# B2B-M3

> Section: B2B wholesale pricing (feat/b2b-wholesale, 2026-10-21)

Ruling B2B-M3 (coordinator, money review M-3) - Loyalty-point redemption is EXCLUDED on tier / group priced lines, consistent with coupons: the redeemable base is `subtotal - nonBaseSubtotal - primaryDiscount` (`loyaltyRedeemableSubtotal`). Cost if wrong: a wholesaler cannot spend points on wholesale lines; they can on base-priced ones.

Checkout half (2026-12-17): the shopper is told BEFORE picking points. `pointsForOrder` (`apps/web/src/app/checkout/_lib/loyaltyEstimate.ts`) mirrors `loyaltyRedeemableSubtotal`; with no eligible goods the points box is off and the reason stands under it, and a mixed cart counts its base-priced lines only.
