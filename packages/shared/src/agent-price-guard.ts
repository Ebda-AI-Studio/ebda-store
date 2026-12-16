/**
 * The price guard of a merchant's own assistant (Ruling AGENT-MERCHANT-RULE-1), as pure functions. It runs in ONE place that cannot
 * interleave: inside the store's Durable Object (`applyAssistantPrice`, packages/repo/src/do/smart-layer.ts), in the same section that
 * writes the price and the journal row. The Worker's cards (apps/api mcp/agent-change/risk.ts) use the same functions.
 */

type Rows = Array<Record<string, { before: unknown; after: unknown }>>;

/**
 * The REFERENCE price of `key` for one product: the price the MERCHANT last set by hand inside the window, or the price at the window
 * start when the merchant made no edit. Assistant changes (raises included) never move it. `rows` are the assistant's journaled changes to
 * that product, oldest first (each row's `fields`); a merchant edit is not journaled, but it shows as a break in the chain: a row whose
 * `before` is not the previous row's `after`, or a live price that is not the last row's `after`. With no journaled change the live price
 * is the reference.
 */
export function referencePriceOf(rows: Rows, key: string, live: number): number {
  const chain = rows
    .map(r => r[key])
    .filter(
      (f): f is { before: number; after: number } =>
        typeof f?.before === 'number' && typeof f?.after === 'number'
    );
  if (chain.length === 0) return live;
  let ref = chain[0].before; // the window start
  for (let i = 1; i < chain.length; i++)
    if (chain[i].before !== chain[i - 1].after) ref = chain[i].before; // the merchant set it between
  if (live !== chain[chain.length - 1].after) ref = live; // the merchant set it after the assistant's last change
  return ref;
}

/**
 * A cut (`next` below the live price) waits for the merchant when it ends below (1 - pct/100) x the reference, or when the journal read was
 * cut at its cap (the reference may be wrong). Integer maths. A change that is not a cut never waits here.
 */
export function priceCutBlocked(o: {
  next: number;
  cur: number | null | undefined;
  reference: number | undefined;
  pct: number;
  windowComplete?: boolean;
}): boolean {
  if (typeof o.cur !== 'number' || !(o.next < o.cur)) return false;
  const ref = o.reference ?? o.cur;
  return ref > 0 && (o.windowComplete === false || o.next * 100 < ref * (100 - o.pct));
}
