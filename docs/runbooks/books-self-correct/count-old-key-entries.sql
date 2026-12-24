-- READ-ONLY. Refund entries booked between 2026-11-23 and 2026-12-08 under the bare provider id (`<order>:partial:<id>`, without
-- `refund:`). One row per store that has any; no row = none.
SELECT j.store_id AS store_id, COUNT(DISTINCT j.id) AS old_key_entries
FROM order_events e
JOIN journal_entries j
  ON j.store_id = e.store_id
 AND j.source = 'order'
 AND j.source_id = e.order_id || ':partial:' || json_extract(e.metadata, '$.refundKey')
WHERE e.to_status = 'partial_refund_recorded'
  AND json_extract(e.metadata, '$.refundKey') NOT LIKE 'refund:%'
GROUP BY j.store_id
