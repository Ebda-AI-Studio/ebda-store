import type { CartItem } from './CartContext';
import { sameLine } from './cart-lines';

/**
 * Adds the server has not answered yet. The screen shows them at once, but they are NOT the cart: what is written to the
 * browser's copy of the cart never holds them. That copy is sent to `/cart/sync` when the server cart is empty, and sync ADDS
 * quantities, so a copy holding an add that also lands by itself would double it. An add still under way is written down
 * separately (a mark), so the next page can wait for it when the shopper leaves in the middle.
 */

/** How long an add may stay unanswered before the shopper is told what to do next. */
export const ADD_LIMIT_MS = 20_000;
/** A mark older than this says nothing about today's cart: dropped without a word. */
const MARK_MAX_AGE_MS = 30 * 60 * 1000;
/** Pauses between the reads of a page that waits for an add of the page before it (few: the cart allows 30 calls a minute). */
export const LEFT_ADD_WAITS_MS = [500, 1000, 2000, 4000, 6000, 7000];

type LineIdentity = Pick<CartItem, 'productId' | 'variantId' | 'note'>;

/** One line with unanswered adds: it shows at least `base + adds` until they are settled. */
export interface PendingLine {
  item: CartItem;
  /** The quantity the server had accepted before the first of these adds. */
  base: number;
  adds: number;
  /** How many of its adds have no answer yet. */
  open: number;
}

function pendingLineOf(lines: readonly PendingLine[], line: LineIdentity): PendingLine | undefined {
  return lines.find(p => sameLine(p.item, line));
}

/** The server's lines with the unanswered adds on top. An answer that already holds the add is not counted twice. */
export function withPendingAdds(
  server: readonly CartItem[],
  lines: readonly PendingLine[]
): CartItem[] {
  const shown = server.map(i => {
    const p = pendingLineOf(lines, i);
    return p && p.base + p.adds > i.quantity ? { ...i, quantity: p.base + p.adds } : i;
  });
  for (const p of lines) {
    if (!server.some(i => sameLine(i, p.item)))
      shown.push({ ...p.item, quantity: p.base + p.adds });
  }
  return shown;
}

/** One more unanswered add of `quantity` on this line. Returns the line's quantity once it has landed. */
export function openAdd(
  lines: PendingLine[],
  accepted: readonly CartItem[],
  item: CartItem,
  quantity: number
): number {
  let p = pendingLineOf(lines, item);
  if (!p) {
    p = { item, base: accepted.find(i => sameLine(i, item))?.quantity ?? 0, adds: 0, open: 0 };
    lines.push(p);
  }
  p.adds += quantity;
  p.open += 1;
  return p.base + p.adds;
}

/** The add has its answer. One that did not land stops being shown; one that did stays until the cart is re-read. */
export function closeAdd(
  lines: PendingLine[],
  item: CartItem,
  quantity: number,
  landed: boolean
): void {
  const p = pendingLineOf(lines, item);
  if (!p) return;
  p.open -= 1;
  if (!landed) p.adds -= quantity;
  if (p.adds <= 0) lines.splice(lines.indexOf(p), 1);
}

/** What may be stored as the cart: the shown lines without the unanswered adds. */
export function withoutPendingAdds(
  shown: readonly CartItem[],
  lines: readonly PendingLine[]
): CartItem[] {
  return shown.flatMap(i => {
    const p = pendingLineOf(lines, i);
    if (!p) return [i];
    return p.base > 0 ? [{ ...i, quantity: p.base }] : [];
  });
}

/** An add under way, as written down for the next page. */
export interface AddMark {
  id: string;
  at: number;
  /** The quantity of the line (or bundle) in the cart once this add has landed. */
  want: number;
  name: string;
  nameAr?: string;
  item?: CartItem;
  bundleId?: string;
}

interface CartContent {
  items: ReadonlyArray<{
    productId: string;
    variantId?: string | null;
    note?: string | null;
    quantity: number;
  }>;
  bundles?: ReadonlyArray<{ bundleId: string; quantity: number }>;
}

/** Is the add in this cart of the server? */
export function hasLanded(
  mark: Pick<AddMark, 'want' | 'item' | 'bundleId'>,
  cart: CartContent
): boolean {
  const { item, bundleId } = mark;
  const quantity = item
    ? cart.items.find(i =>
        sameLine(
          { ...i, variantId: i.variantId ?? undefined, note: i.note ?? undefined },
          { ...item, note: item.note || undefined }
        )
      )?.quantity
    : cart.bundles
        ?.filter(b => b.bundleId === bundleId)
        .reduce((sum, bundle) => sum + bundle.quantity, 0);
  return (quantity ?? 0) >= mark.want;
}

const marksKeyFor = (cartStorageKey: string): string => `${cartStorageKey}:adding`;

export function readAddMarks(cartStorageKey: string): AddMark[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(marksKeyFor(cartStorageKey)) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return (parsed as Array<AddMark | null>).filter(
      (m): m is AddMark =>
        !!m && typeof m.id === 'string' && m.want > 0 && now - m.at < MARK_MAX_AGE_MS
    );
  } catch {
    return []; // storage off or damaged
  }
}

function writeAddMarks(cartStorageKey: string, marks: AddMark[]): void {
  try {
    if (marks.length === 0) localStorage.removeItem(marksKeyFor(cartStorageKey));
    else localStorage.setItem(marksKeyFor(cartStorageKey), JSON.stringify(marks));
  } catch {
    // storage off or full: the add itself does not depend on the mark
  }
}

export function saveAddMark(cartStorageKey: string, mark: AddMark): void {
  writeAddMarks(cartStorageKey, [...readAddMarks(cartStorageKey), mark]);
}

export function dropAddMark(cartStorageKey: string, id: string): void {
  writeAddMarks(
    cartStorageKey,
    readAddMarks(cartStorageKey).filter(m => m.id !== id)
  );
}

/**
 * Did the server say no, or do we simply not know? A dropped connection, no answer in time or a server fault can come AFTER the
 * line was written, so those are checked against the cart before the shopper reads "try again".
 */
const NOT_AN_ANSWER = new Set([
  'TIMEOUT',
  'NETWORK_ERROR',
  'INVALID_RESPONSE',
  'UNKNOWN',
  'INTERNAL_ERROR',
]);
/** The cart read that settles a doubt may not itself keep the shopper waiting. */
const CHECK_LIMIT_MS = 5000;

interface Answer<C> {
  success: boolean;
  data?: { cart?: C };
  error?: { code?: string; message?: string };
}
type AddOutcome<C> =
  | { is: 'landed'; cart: C }
  /** The server said no, or the cart shows that the add is not there. `error` is the raw answer. */
  | { is: 'refused'; error: Answer<C>['error'] }
  /** Nobody can say: the shopper has to look at the cart before adding again. */
  | { is: 'unsure' };

/** Send one add and find out what became of it, within ADD_LIMIT_MS plus one short look at the cart. */
export async function deliverAdd<C>(o: {
  send: (signal: AbortSignal) => Promise<Answer<C>>;
  readCart: () => Promise<Answer<C>>;
  /** Does this cart hold the add? `unsure` when the cart alone cannot tell. */
  holds: (cart: C) => boolean | 'unsure';
}): Promise<AddOutcome<C>> {
  const giveUp = new AbortController();
  const answer = await orAfter(
    o.send(giveUp.signal).catch(
      (): Answer<C> => ({
        success: false,
        error: { code: 'NETWORK_ERROR' },
      })
    ),
    ADD_LIMIT_MS,
    (): Answer<C> => ({ success: false, error: { code: 'TIMEOUT' } })
  );
  if (answer.success && answer.data?.cart) return { is: 'landed', cart: answer.data.cart };
  // a bundle refusal is a bare string, not `{ code }` (lib/bundle-cart-errors.ts): a refusal all the same
  const raw: unknown = answer.error;
  const code = typeof raw === 'string' ? raw : answer.error?.code;
  if (code && !NOT_AN_ANSWER.has(code)) return { is: 'refused', error: answer.error };
  giveUp.abort();
  const look = await readCartInTime(o.readCart);
  const cart = look?.success ? look.data?.cart : undefined;
  if (!cart) return { is: 'unsure' };
  const held = o.holds(cart);
  if (held === true) return { is: 'landed', cart };
  // after a timeout the add may still be on its way: not in the cart NOW is no proof
  return held === 'unsure' || code === 'TIMEOUT'
    ? { is: 'unsure' }
    : { is: 'refused', error: answer.error };
}

/** The server's cart, or null when the read fails or takes longer than CHECK_LIMIT_MS. */
export function readCartInTime<C>(readCart: () => Promise<Answer<C>>): Promise<Answer<C> | null> {
  return orAfter<Answer<C> | null>(
    readCart().catch(() => null),
    CHECK_LIMIT_MS,
    () => null
  );
}

/** `work`, or `late` when it has not answered after `ms`. */
async function orAfter<T>(work: Promise<T>, ms: number, late: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>(resolve => {
        timer = setTimeout(() => resolve(late()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
