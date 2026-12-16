/**
 * The base a loyalty earn was computed on (goods after discounts, piastres) is kept on the earn's ledger row so a partial return
 * can price its share on the same base. The ledger has no structured column for it (and a new StoreDO column is not worth one
 * number), so it rides at the end of the row's description as `[earn-base:<piastres>]`.
 *
 * ONE place writes it (`withEarnBase`), ONE place reads it (`earnBaseOf`) and ONE place hides it (`stripEarnBase`): every code
 * that hands a ledger description to a person or a file (history list, personal-data export, the shopper's screen) calls
 * `stripEarnBase`; `tests/unit/loyalty-earn-base-readers.test.ts` fails when a reader of the description does not.
 */
const TAG = /\s*\[earn-base:(\d+)\]/;

export function withEarnBase(description: string, baseMinor: number): string {
  return `${description} [earn-base:${Math.max(0, Math.trunc(baseMinor))}]`;
}

/** The stored earn base, or null for an earn written before the base was stored (earned on the order total). */
export function earnBaseOf(description: unknown): number | null {
  const m = TAG.exec(String(description ?? ''));
  return m ? Number(m[1]) : null;
}

/** The description as a person reads it: without the bookkeeping tag. Null and undefined pass through. */
export function stripEarnBase<T extends string | null | undefined>(description: T): T {
  return (typeof description === 'string' ? description.replace(TAG, '') : description) as T;
}
