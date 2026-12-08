/**
 * What a refused quantity change on the cart page should SAY, by the code the API (or the client) gave. Only the API's stock
 * refusal means "no more of this item"; a server fault, a timeout, a bad answer or a dropped connection is a connection
 * problem, and a line that is gone (removed in another tab) says so. A code nobody knows is the general message, never the stock one.
 */
export type CartUpdateErrorKind = 'throttled' | 'stock' | 'gone' | 'general';

export function cartUpdateErrorKind(code: string | undefined): CartUpdateErrorKind {
  if (code === 'RATE_LIMITED') return 'throttled';
  if (code === 'INSUFFICIENT_INVENTORY') return 'stock';
  if (code === 'NOT_FOUND') return 'gone';
  return 'general';
}
