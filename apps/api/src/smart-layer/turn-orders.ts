/**
 * The order ids a turn's order reads returned. Kept apart from cancel-chip.ts with no imports on purpose: ai-guard.ts needs this, and must not
 * pull the order service (and with it the whole catalogue of services) into everything that loads the guard.
 */
const ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A tool result that names an order number carries that order's `id`. */
export function orderIdsOfTurn(messages: unknown[]): string[] {
  const ids = new Set<string>();
  for (const m of messages as Array<Record<string, unknown>>) {
    if (m?.role !== 'tool' || typeof m.content !== 'string') continue;
    if (!/"orderNumber"\s*:/.test(m.content)) continue;
    for (const x of m.content.matchAll(/"id"\s*:\s*"([^"]+)"/g))
      if (ORDER_ID.test(x[1]!)) ids.add(x[1]!);
  }
  return [...ids];
}
