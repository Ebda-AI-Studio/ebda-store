# COD-VOID-LIKE-SHOPIFY-1221 (row 892)

- One predicate: exactly one COD row, cancelled or expired. Check it inside StoreDO settlement and when exposing the merchant action.
- Refuse manual mark-paid for voided COD with bilingual guidance; in a batch, preserve successful settlements and report skipped voids.
- Keep delivery cash evidence on the payment timeline; keep statement cash in the existing remittance journal. Alert for review, without completing the voided payment, issuing a receipt, or marking the order paid.
- Leave live COD, server-calculated integer piasters, sequencing, and existing closed-order/refund and duplicate safeguards unchanged.
- Workerd exercises refused and live settlement on all three paths, repeat delivery, and statement replay. GitHub CI only; no production changes.
