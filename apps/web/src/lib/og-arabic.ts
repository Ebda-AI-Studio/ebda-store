/**
 * Arabic for the /og card. The renderer neither joins Arabic letters nor orders them right to left, and its
 * font library throws on many ordinary words when it tries. So it is given letters that are already joined
 * (Unicode presentation forms, which it draws as they are) in the order they appear on screen.
 *
 * Only what a shop name holds: the Arabic letters below, with Latin words and digits around them.
 */

/** letter → [first presentation form, how many forms]: isolated, final, initial, medial, in that order. */
const FORMS: Record<string, [number, number]> = {};
// U+0621..U+064A have their forms side by side from U+FE80, in the letters' own order (no forms for U+063B..U+0640).
const COUNTS = [1, 2, 2, 2, 2, 4, 2, 4, 2, 4, 4, 4, 4, 4, 2, 2, 2, 2, 4, 4, 4, 4, 4, 4, 4, 4];
const COUNTS_FROM_FEH = [4, 4, 4, 4, 4, 4, 4, 2, 2, 4];
let next = 0xfe80;
for (const [start, counts] of [
  [0x0621, COUNTS],
  [0x0641, COUNTS_FROM_FEH],
] as const) {
  counts.forEach((count, i) => {
    FORMS[String.fromCharCode(start + i)] = [next, count];
    next += count;
  });
}
// The letters Egyptian and Gulf shop names borrow: peh, tcheh, jeh, veh, keheh, gaf, Farsi yeh.
Object.assign(FORMS, {
  پ: [0xfb56, 4],
  چ: [0xfb7a, 4],
  ژ: [0xfb8a, 2],
  ڤ: [0xfb6a, 4],
  ک: [0xfb8e, 4],
  گ: [0xfb92, 4],
  ی: [0xfbfc, 4],
});

/** lam + one of these is drawn as one glyph. */
const LAM_ALEF: Record<string, number> = { آ: 0xfef5, أ: 0xfef7, إ: 0xfef9, ا: 0xfefb };

/** Harakat, tatweel and the invisible direction marks: dropped, the card does not need them. */
const DROPPED = /[\u064B-\u065F\u0670\u0640\u061C\u200C-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const PUNCTUATION: Record<string, string> = { '،': ',', '؛': ';', '؟': '?' };
const MIRRORED: Record<string, string> = {
  '(': ')',
  ')': '(',
  '[': ']',
  ']': '[',
  '«': '»',
  '»': '«',
  '‹': '›',
  '›': '‹',
  '<': '>',
  '>': '<',
};
/** What keeps its own left-to-right order inside an Arabic word: Latin and digits, with a mark between two. */
const LEFT_TO_RIGHT = String.raw`[\p{Script=Latin}\p{M}0-9\u0660-\u0669\u06F0-\u06F9]+(?:[.,:/'\-][\p{Script=Latin}\p{M}0-9\u0660-\u0669\u06F0-\u06F9]+)*`;
/** Anything right-to-left still there after shaping (Arabic-Indic digits are drawn as they are). */
const UNDRAWABLE = /[\u0590-\u065F\u066A-\u06EF\u06FA-\u08FF\uFB1D-\uFB4F]/;
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const ARABIC_LETTER = new RegExp(`[${Object.keys(FORMS).join('')}]`);

/** A run of Arabic letters, joined, then turned round into screen order. */
function joinLetters(run: string): string {
  const out: string[] = [];
  let previousJoins = false;
  for (let i = 0; i < run.length; i++) {
    const ligature = run[i] === 'ل' ? LAM_ALEF[run[i + 1] ?? ''] : undefined;
    if (ligature) {
      out.push(String.fromCharCode(ligature + (previousJoins ? 1 : 0)));
      previousJoins = false;
      i++;
      continue;
    }
    const [first, count] = FORMS[run[i]!]!;
    const joinsBack = previousJoins && count > 1;
    const joinsOn = count === 4 && (FORMS[run[i + 1] ?? '']?.[1] ?? 0) > 1;
    const form = joinsOn ? (joinsBack ? 3 : 2) : joinsBack ? 1 : 0;
    out.push(String.fromCharCode(first + form));
    previousJoins = count === 4;
  }
  return out.reverse().join('');
}

/** One word that holds Arabic, as it is seen: its runs right to left, digits and Latin kept in their own order. */
function visualWord(word: string): string {
  const letters = Object.keys(FORMS).join('');
  const runs = word.match(new RegExp(`[${letters}]+|${LEFT_TO_RIGHT}|.`, 'gu')) ?? [];
  return runs
    .map(run => (ARABIC_LETTER.test(run) ? joinLetters(run) : (MIRRORED[run] ?? run)))
    .reverse()
    .join('');
}

export interface OgLine {
  rtl: boolean;
  /** In reading order; each is drawn left to right as it stands. */
  words: string[];
}

/**
 * `text` ready for the renderer: `rtl` says which side the first word goes. Text with no right-to-left
 * letter comes back whole. `null`: it holds a script this cannot draw, so leave it off.
 */
export function ogLine(text: string): OgLine | null {
  if (!RIGHT_TO_LEFT.test(text)) return { rtl: false, words: [text] };
  const clean = text
    .normalize('NFKC')
    .replace(DROPPED, '')
    .replace(/[،؛؟]/g, mark => PUNCTUATION[mark]!);
  const words = clean.split(/\s+/).filter(Boolean);
  // The first letter decides which way the line reads (as a browser does with dir="auto").
  const firstLetter = clean.match(/\p{L}/u)?.[0];
  const rtl = !firstLetter || RIGHT_TO_LEFT.test(firstLetter);

  // Words of the other direction stay together and in their own order inside the line. A number follows the
  // word of letters before it (as in a browser), and a mark between two Arabic words stays between them.
  const kinds = words.map(word =>
    ARABIC_LETTER.test(word)
      ? 'arabic'
      : /\p{L}/u.test(word)
        ? 'latin'
        : /\p{N}/u.test(word)
          ? 'number'
          : 'mark'
  );
  let before = false;
  const inArabic = kinds.map((kind, i) => {
    if (kind === 'arabic') return (before = true);
    if (kind === 'latin') return (before = false);
    if (kind === 'number') return before;
    const after = kinds.slice(i + 1).find(k => k !== 'mark');
    return before && (after === 'arabic' || after === 'number');
  });
  const groups: { arabic: boolean; words: string[] }[] = [];
  words.forEach((word, i) => {
    const arabic = inArabic[i]!;
    const last = groups[groups.length - 1];
    if (last && last.arabic === arabic) last.words.push(word);
    else groups.push({ arabic, words: [word] });
  });
  const out = groups.flatMap(({ arabic, words }) => {
    if (arabic) {
      const seen = words.map(visualWord);
      return rtl ? seen : [seen.reverse().join(' ')];
    }
    if (!rtl) return words;
    // A mark at either end belongs to the line, not to the Latin phrase beside it.
    const first = words.findIndex(w => /[\p{L}\p{N}]/u.test(w));
    if (first < 0) return words.map(visualWord);
    const end = words.length - [...words].reverse().findIndex(w => /[\p{L}\p{N}]/u.test(w));
    return [
      ...words.slice(0, first).map(visualWord),
      words.slice(first, end).join(' '),
      ...words.slice(end).map(visualWord),
    ];
  });
  return out.some(word => UNDRAWABLE.test(word)) ? null : { rtl, words: out };
}
