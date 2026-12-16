/**
 * The base a loyalty earn was computed on (goods after discounts, piastres) is kept on the earn's ledger row so a partial return
 * can price its share on the same base. The ledger has no structured column for it (and a new StoreDO column is not worth one
 * number), so it rides at the end of the row's description as `[earn-base:<piastres>]`.
 *
 * ONE place writes it (`withEarnBase`), ONE place reads it (`earnBaseOf`) and ONE place hides it (`stripEarnBase`): every code
 * that hands a ledger description to a person or a file (history list, personal-data export, the shopper's screen) calls
 * `stripEarnBase`; `tests/unit/loyalty-earn-base-readers.test.ts` fails when a reader of the description does not.
 *
 * Parsing is linear (indexOf and a digit scan, no regular expression): a description is free text, so it must never be
 * able to make the match slow.
 */
const OPEN = '[earn-base:';

/** Locate the tag: where it starts, where it ends (after the `]`) and its digits, or null. One pass per candidate start. */
function findTag(text: string): { start: number; end: number; digits: string } | null {
  let from = 0;
  for (;;) {
    const start = text.indexOf(OPEN, from);
    if (start < 0) return null;
    let i = start + OPEN.length;
    while (i < text.length && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57) i++;
    if (i > start + OPEN.length && text.charAt(i) === ']')
      return { start, end: i + 1, digits: text.slice(start + OPEN.length, i) };
    from = start + 1;
  }
}

export function withEarnBase(description: string, baseMinor: number): string {
  return `${description} ${OPEN}${Math.max(0, Math.trunc(baseMinor))}]`;
}

/** The stored earn base, or null for an earn written before the base was stored (earned on the order total). */
export function earnBaseOf(description: unknown): number | null {
  const tag = findTag(String(description ?? ''));
  return tag ? Number(tag.digits) : null;
}

/** The description as a person reads it: without the bookkeeping tag. Null and undefined pass through. */
export function stripEarnBase<T extends string | null | undefined>(description: T): T {
  if (typeof description !== 'string') return description;
  const tag = findTag(description);
  if (!tag) return description;
  // the single space `withEarnBase` puts before the tag goes with it; nothing else is trimmed
  const cut =
    tag.start > 0 && description.charAt(tag.start - 1) === ' ' ? tag.start - 1 : tag.start;
  return (description.slice(0, cut) + description.slice(tag.end)) as T;
}
