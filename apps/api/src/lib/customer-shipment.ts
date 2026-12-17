/**
 * What a SHOPPER may read of a shipment's status history. Each entry the carrier or the merchant wrote can carry free text
 * (`description`, `location`): "Marked cancelled by the merchant (carrier did not cancel)", a hub's sort code, a driver's note.
 * That text is the merchant's, in whatever language the carrier wrote it. A shopper gets only the status and the time; the page
 * words the status itself in the shopper's language (apps/web shopperTimelineLabel). A booking that failed or is still being
 * booked is never shown. Merchants and staff keep the full entries.
 */
export interface ShopperShipmentEntry {
  status: string;
  timestamp: string;
}

const HIDDEN_FROM_SHOPPER = new Set(['creating', 'creation_failed']);

export function shopperShipmentHistory(history: unknown): ShopperShipmentEntry[] {
  if (!Array.isArray(history)) return [];
  const out: ShopperShipmentEntry[] = [];
  for (const h of history) {
    if (!h || typeof h !== 'object') continue;
    const { status, timestamp } = h as { status?: unknown; timestamp?: unknown };
    if (typeof status !== 'string' || typeof timestamp !== 'string') continue;
    if (HIDDEN_FROM_SHOPPER.has(status)) continue;
    out.push({ status, timestamp });
  }
  return out;
}
