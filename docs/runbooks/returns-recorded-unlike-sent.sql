-- READ ONLY. One store's database at a time. Returns completed outside the card whose recorded figure differs from what
-- the payment company had already been asked to send for that return (and did not refuse). Amounts are in piastres.
-- Rows written before the fix are not corrected: each one is for the owner to look at.
SELECT r.id AS return_id, r.order_id, r.refund_method, r.refunded_at, r.refund_amount AS recorded,
       SUM(json_extract(c.details, '$.amount')) AS sent
FROM returns r
JOIN payment_events c
  ON c.order_id = r.order_id
 AND c.event_type = 'refund_initiated'
 AND json_extract(c.details, '$.refundKey') = 'return:' || r.id
WHERE r.status = 'completed'
  AND r.refund_method NOT IN ('original', 'gateway', 'original_payment')
  AND NOT EXISTS (
    SELECT 1 FROM payment_events x
    WHERE x.payment_id = c.payment_id
      AND x.event_type = 'refund_failed'
      AND json_extract(x.details, '$.claimId') = json_extract(c.details, '$.claimId')
  )
GROUP BY r.id
HAVING sent <> recorded
ORDER BY r.refunded_at
