/**
 * Order of the values of a product option (sizes first of all).
 *
 * One place decides it for the shop, the cart pickers, the filters and the dashboard:
 *  - a merchant's own order is stored in `position` at OPTION_VALUE_HAND_BASE + index. A value created by the normal flow
 *    has a small position (0, 1, 2 ...), so "was this ordered by hand" is read from the positions alone, with no extra column
 *    and nothing to migrate; every reader that sorts by `position` still sees the right order;
 *  - an option never ordered by hand whose values are ALL plain known sizes of one family (XXS..5XL, or numbers like EU
 *    sizes) shows in natural order; anything else (colours, words, a mix) keeps the stored order;
 *  - a new known size is placed in its natural place: while the option is not hand ordered it is a plain append (the display
 *    sorts it); in a hand order it goes before the first existing size that is larger, the rest keep their relative order.
 */

export const OPTION_VALUE_HAND_BASE = 1000;

/** Letter sizes in order. Several spellings of one size share a rank. */
const LETTER_RANKS: Array<[string[], number]> = [
  [['xxxs', '3xs'], 1],
  [['xxs', '2xs'], 2],
  [['xs', 'x-small', 'xsmall', 'extra small', 'extra-small'], 3],
  [['s', 'small', 'صغير'], 4],
  [['m', 'medium', 'متوسط', 'وسط'], 5],
  [['l', 'large', 'كبير'], 6],
  [['xl', 'x-large', 'xlarge', 'extra large', 'extra-large'], 7],
  [['xxl', '2xl', 'xx-large', 'xxlarge'], 8],
  [['xxxl', '3xl', 'xxx-large'], 9],
  [['xxxxl', '4xl'], 10],
  [['xxxxxl', '5xl'], 11],
];
const LETTER_MAP = new Map<string, number>();
for (const [spellings, rank] of LETTER_RANKS) for (const s of spellings) LETTER_MAP.set(s, rank);

/** Numbers sit above the letters (rank 1000 + n) so a number never equals a letter size. */
const NUMBER_BASE = 1000;

function norm(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, ' ');
}

/** The place of a plain known size on one line, or null for anything else (a colour, a word, "2 liters"). */
export function sizeRank(value: string): number | null {
  const n = norm(value);
  const letter = LETTER_MAP.get(n);
  if (letter !== undefined) return letter;
  if (/^\d{1,3}(\.\d)?$/.test(n)) return NUMBER_BASE + parseFloat(n);
  return null;
}

const isLetterRank = (r: number) => r < NUMBER_BASE;

export interface OrderedValue {
  value: string;
  position: number;
}

/** True when any value carries a merchant-set position (at or above the base). */
export function isHandOrdered(positions: readonly number[]): boolean {
  return positions.some(p => p >= OPTION_VALUE_HAND_BASE);
}

/** The ranks when EVERY value is a known size of one family; else null. */
function allKnownRanks(values: readonly OrderedValue[]): number[] | null {
  if (values.length === 0) return null;
  const ranks: number[] = [];
  for (const v of values) {
    const r = sizeRank(v.value);
    if (r === null) return null;
    ranks.push(r);
  }
  const letters = ranks.filter(isLetterRank).length;
  if (letters !== 0 && letters !== ranks.length) return null;
  return ranks;
}

const byPosition = <T extends OrderedValue>(a: T, b: T) => a.position - b.position;

/** The values in the order every reader shows them. Returns a new array. */
export function orderOptionValues<T extends OrderedValue>(values: readonly T[]): T[] {
  const stored = values.map((v, i) => ({ v, i })).sort((a, b) => byPosition(a.v, b.v) || a.i - b.i);
  const sorted = stored.map(s => s.v);
  if (isHandOrdered(sorted.map(v => v.position))) return sorted;
  const ranks = allKnownRanks(sorted);
  if (!ranks) return sorted;
  return sorted
    .map((v, i) => ({ v, r: ranks[i], i }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(x => x.v);
}

export interface NewValuePlan {
  /** Position for the new value. */
  position: number;
  /** Existing values whose position must change (only in a hand order, to make room). */
  existing?: Array<{ value: string; position: number }>;
}

/** Where a new value goes. See the file header. */
export function positionsForNewValue(
  existing: readonly OrderedValue[],
  value: string
): NewValuePlan {
  const maxPos = existing.reduce((m, e) => Math.max(m, e.position), -1);
  if (!isHandOrdered(existing.map(e => e.position))) {
    return {
      position: existing.length === 0 ? 0 : Math.max(maxPos + 1, existing.length),
      existing: [],
    };
  }
  const rank = sizeRank(value);
  const ordered = orderOptionValues(existing);
  let at = ordered.length;
  if (rank !== null) {
    const idx = ordered.findIndex(e => {
      const r = sizeRank(e.value);
      return r !== null && isLetterRank(r) === isLetterRank(rank) && r > rank;
    });
    if (idx !== -1) at = idx;
  }
  const plan: NewValuePlan = {
    position: OPTION_VALUE_HAND_BASE + at,
    existing: [],
  };
  ordered.forEach((e, i) => {
    const want = OPTION_VALUE_HAND_BASE + (i >= at ? i + 1 : i);
    if (e.position !== want) plan.existing!.push({ value: e.value, position: want });
  });
  return plan;
}

/** Positions that store `ids` in this order as a hand order. */
export function positionsForOrder(ids: readonly string[]): Array<{ id: string; position: number }> {
  return ids.map((id, i) => ({ id, position: OPTION_VALUE_HAND_BASE + i }));
}
