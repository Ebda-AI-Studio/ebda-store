/**
 * Ranking for `show_me_where`: which screens answer a merchant's words. Words are matched against WHOLE words of a screen's title and
 * examples, never against pieces of a word. The old rule (`text.includes(word)`) let "order" match "Backorders" and "ordered", so
 * "Cancel order" listed the Backorders screen beside (and, on a tie, before) the order screen (register row 3673).
 * A word matches a screen word when they are equal, or when one starts with the other and the shorter is at least 4 letters
 * (a plural: "order" ~ "orders"; "order" does NOT match "ordered" or "backorders"; Arabic "الاوردر" ~ "اوردر" once the article is removed).
 */
import { foldArabic } from '@ebda/shared/smart-layer';

const MIN_PREFIX = 4;
/** Words that say nothing about WHICH screen: left in, «I want to …» counts for every screen whose examples are written that way. */
const FILLER = new Set([
  'an',
  'to',
  'the',
  'my',
  'is',
  'of',
  'and',
  'for',
  'do',
  'how',
  'can',
  'want',
  'عايز',
  'ازاي',
  'على',
  'في',
  'من',
  'ده',
  'دي',
]);

/** Folded lower-case words of a text, with the Arabic article «ال» removed from words longer than 4 letters. */
function wordsOf(text: string): string[] {
  return foldArabic(text)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map(w => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w))
    .filter(w => w.length > 1 && !FILLER.has(w));
}

function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= MIN_PREFIX && long.length - short.length <= 1 && long.startsWith(short);
}

interface RankableCap {
  id: string;
  title: { ar: string; en: string };
  examples: readonly string[];
}

/** How many of the merchant's words each screen answers, best first; on a tie the screen whose TITLE carries more of them, then id. Screens that answer none are left out. */
export function rankScreens<C extends RankableCap>(query: string, caps: Iterable<C>): C[] {
  const words = wordsOf(query);
  return [...caps]
    .map(c => {
      const hits = (text: string) => {
        const own = wordsOf(text);
        return words.filter(w => own.some(o => sameWord(w, o))).length;
      };
      const title = `${c.title.ar} ${c.title.en}`;
      return { c, n: hits([title, ...c.examples].join(' ')), inTitle: hits(title) };
    })
    .filter(x => x.n > 0)
    .sort((x, y) => y.n - x.n || y.inTitle - x.inTitle || x.c.id.localeCompare(y.c.id))
    .map(x => x.c);
}
