-- READ-ONLY. Refunds of booked, open orders that have no entry of their own. Once the store is switched on, the next money fact of such
-- an order books them too. `manual_same_amount` = manual journal entries of exactly that amount, posted after the refund: a hint that
-- a person booked it by hand, never a proof (a manual entry names no order; a different amount or date is not found).
WITH refunds AS (
  SELECT e.store_id, e.order_id, json_extract(e.metadata, '$.refundKey') AS refund_key,
         json_extract(e.metadata, '$.amount') AS amount, e.created_at AS refunded_at
  FROM order_events e
  WHERE e.to_status IN ('partial_refund_recorded', 'backorder_line_cancelled')
    AND json_extract(e.metadata, '$.refundKey') IS NOT NULL
    -- a refund made only in the provider's dashboard is never booked by the store itself
    AND NOT (
      COALESCE(json_extract(e.metadata, '$.external'), 0) = 1
      AND json_extract(e.metadata, '$.refundKey') NOT LIKE 'instapay:%'
      AND NOT EXISTS (
        SELECT 1 FROM payment_events p
        WHERE p.store_id = e.store_id AND p.order_id = e.order_id AND p.event_type = 'refund_completed'
          AND json_extract(p.details, '$.refundId') = json_extract(e.metadata, '$.refundKey')
      )
    )
  UNION ALL
  SELECT r.store_id, r.order_id, r.id, r.refund_amount, COALESCE(r.refunded_at, r.updated_at)
  FROM returns r
  WHERE r.status = 'completed' AND r.type IN ('return', 'refund')
)
SELECT f.store_id AS store_id, o.order_number AS order_number, f.refund_key AS refund_key, f.amount AS amount,
       f.refunded_at AS refunded_at,
       (SELECT COUNT(DISTINCT m.id) FROM journal_entries m JOIN journal_lines l ON l.entry_id = m.id
         WHERE m.store_id = f.store_id AND m.source = 'manual' AND m.status = 'posted'
           AND COALESCE(m.source_id, '') NOT LIKE 'wallet:%'
           AND m.created_at >= f.refunded_at AND l.credit = f.amount) AS manual_same_amount
FROM refunds f
JOIN orders o ON o.id = f.order_id AND o.store_id = f.store_id
WHERE o.status NOT IN ('cancelled', 'refunded') AND o.deleted_at IS NULL
  AND EXISTS (
    SELECT 1 FROM journal_entries s
    WHERE s.store_id = f.store_id AND s.source = 'order' AND s.source_id = f.order_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM journal_entries j
    WHERE j.store_id = f.store_id AND j.source = 'order'
      AND j.source_id IN (
        f.order_id || ':partial:' || f.refund_key,
        f.order_id || ':partial:' || f.refund_key || ':cogs',
        f.order_id || ':partial:refund:' || f.refund_key
      )
  )
ORDER BY f.refunded_at
