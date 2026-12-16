/**
 * Query-time Franco (Arabizi) to Arabic for storefront search (Ruling SEARCH-FRANCO-1, supersedes the stored-spellings idea of #886).
 *
 * A shopper types Arabic in Latin letters and digits ("5atem", "7ala2", "silsila", "3abaya"). The catalogue is Arabic, so the
 * query is turned into several candidate Arabic spellings and each is searched as a normal word. Deterministic, no AI call, works
 * for any catalogue, needs no stored words. Short vowels are written or dropped in Arabic, so one word has many candidates:
 * a beam search keeps the cheapest few (a plain choice costs 0, a rarer one 1 or 2).
 *
 * `searchQueryForms(raw)` is what both search engines call: it returns extra query strings (a Latin word replaced by one of its
 * Arabic candidates or by an Egyptian synonym) and whether a token is surely Franco. The caller searches the raw query first and
 * appends the forms' hits, so a query that already matches (English words, SKUs, sizes, numbers) is never changed.
 */
import { normalizeArabicSearch } from './arabic-normalize';
import { egyptianSynonyms } from './egyptian-synonyms';

type Opt = readonly [string, number];

const DIGITS: Record<string, readonly Opt[]> = {
  '2': [
    ['ق', 0],
    ['ء', 0],
    ['ا', 1],
  ],
  '3': [['ع', 0]],
  '5': [['خ', 0]],
  '6': [
    ['ط', 0],
    ['ت', 2],
  ],
  '7': [['ح', 0]],
  '8': [
    ['غ', 0],
    ['ق', 1],
  ],
  '9': [
    ['ص', 0],
    ['ق', 0],
  ],
};

/** A digit followed by an apostrophe is the dotted letter: 3' غ, 7' خ, 6' ظ, 9' ض, 2' أ. */
const PRIMED: Record<string, readonly Opt[]> = {
  '3': [['غ', 0]],
  '7': [['خ', 0]],
  '6': [
    ['ظ', 0],
    ['ض', 1],
  ],
  '9': [['ض', 0]],
  '5': [['خ', 0]],
};

const CONSONANTS: Record<string, readonly Opt[]> = {
  b: [['ب', 0]],
  p: [['ب', 0]],
  t: [
    ['ت', 0],
    ['ط', 1],
  ],
  d: [
    ['د', 0],
    ['ذ', 1],
    ['ض', 1],
  ],
  k: [
    ['ك', 0],
    ['ق', 1],
  ],
  q: [
    ['ق', 0],
    ['ك', 1],
  ],
  g: [
    ['ج', 0],
    ['ق', 1],
    ['غ', 2],
  ],
  j: [['ج', 0]],
  s: [
    ['س', 0],
    ['ص', 1],
    ['ث', 1],
  ],
  z: [
    ['ز', 0],
    ['ظ', 1],
    ['ذ', 1],
  ],
  h: [
    ['ه', 0],
    ['ح', 1],
  ],
  f: [['ف', 0]],
  v: [['ف', 0]],
  l: [['ل', 0]],
  m: [['م', 0]],
  n: [['ن', 0]],
  r: [['ر', 0]],
  w: [['و', 0]],
  y: [['ي', 0]],
  x: [['كس', 0]],
  c: [
    ['ك', 0],
    ['س', 1],
  ],
};

const DIGRAPHS: Record<string, readonly Opt[]> = {
  sh: [['ش', 0]],
  kh: [['خ', 0]],
  gh: [['غ', 0]],
  ch: [
    ['ش', 0],
    ['تش', 1],
    ['ك', 1],
  ],
  th: [
    ['ث', 0],
    ['ذ', 1],
    ['ت', 1],
  ],
  dh: [
    ['ذ', 0],
    ['ض', 1],
  ],
  ou: [['و', 0]],
  oo: [['و', 0]],
  ee: [['ي', 0]],
  aa: [['ا', 0]],
  ai: [
    ['ي', 0],
    ['اي', 0],
  ],
  ay: [
    ['ي', 0],
    ['اي', 0],
  ],
  ei: [
    ['ي', 0],
    ['اي', 0],
  ],
  ey: [
    ['ي', 0],
    ['اي', 0],
  ],
};

type Pos = 'first' | 'mid' | 'last';
/** A short vowel: dropped in written Arabic or spelled with a long-vowel letter, depending on the word. */
function vowelOpts(v: string, pos: Pos): readonly Opt[] {
  if (pos === 'first') {
    if (v === 'o' || v === 'u')
      return [
        ['ا', 0],
        ['او', 1],
        ['ع', 2],
      ];
    return [
      ['ا', 0],
      ['ع', 2],
    ];
  }
  if (pos === 'last') {
    if (v === 'a')
      return [
        ['ة', 0],
        ['ا', 0],
        ['', 1],
      ];
    if (v === 'e')
      return [
        ['ة', 0],
        ['', 0],
        ['ي', 1],
      ];
    if (v === 'i')
      return [
        ['ي', 0],
        ['', 1],
      ];
    return [
      ['و', 0],
      ['', 1],
    ];
  }
  if (v === 'a')
    return [
      ['', 0],
      ['ا', 0],
    ];
  if (v === 'e')
    return [
      ['', 0],
      ['ي', 1],
      ['ا', 1],
    ];
  if (v === 'i')
    return [
      ['', 0],
      ['ي', 0],
    ];
  return [
    ['', 0],
    ['و', 0],
  ];
}

const VOWELS = 'aeiou';
const BEAM = 96;
/** Most candidates kept for one word. */
const FRANCO_MAX_CANDIDATES = 24;
/** Most query forms one search may add (every one is an index lookup). */
const FRANCO_MAX_FORMS = 16;
/**
 * Fewest letters of a candidate for a word that is NOT surely Franco (no digit letter). A 3-letter Arabic word is too often an
 * English word's dropped-vowel spelling: gold -> جلد (leather), hat -> هات (inside هاتف), set -> سط. A word with a digit letter
 * ("7ala2", "sha7en") keeps 3 letters: the digit says it is Franco.
 */
const FRANCO_MIN_LETTERS_WEAK = 4;
const FRANCO_MIN_LETTERS_STRONG = 3;
/** A word that is not surely Franco is expanded only while the typed words match fewer products than this. */
export const FRANCO_WEAK_BELOW = 12;
const MAX_TOKEN = 24;

interface Unit {
  opts: readonly Opt[];
  /** The consonant char of a doubled letter ("ll"): the second is optional. */
  repeat: boolean;
}

function units(tok: string): Unit[] {
  const out: Unit[] = [];
  let prev = '';
  for (let i = 0; i < tok.length; i++) {
    const c = tok[i]!;
    const two = tok.slice(i, i + 2);
    const last = i === tok.length - 1;
    const first = i === 0;
    if (DIGRAPHS[two]) {
      out.push({ opts: DIGRAPHS[two]!, repeat: false });
      i++;
      prev = '';
      continue;
    }
    if (DIGITS[c]) {
      const marked = tok[i + 1] === "'" ? PRIMED[c] : undefined;
      if (marked) i++;
      out.push({ opts: marked ?? DIGITS[c]!, repeat: false });
      prev = '';
      continue;
    }
    if (c === "'") continue;
    if (VOWELS.includes(c)) {
      out.push({ opts: vowelOpts(c, first ? 'first' : last ? 'last' : 'mid'), repeat: false });
      prev = '';
      continue;
    }
    const o = CONSONANTS[c];
    if (!o) continue;
    if (prev === c) out.push({ opts: [...o.slice(0, 1), ['', 0]], repeat: true });
    else out.push({ opts: o, repeat: false });
    prev = c;
  }
  return out;
}

/** Arabic candidate spellings of one Latin Franco token, best first (folded: ة is ه after search folding). */
// pq-allow(unused-export): test seam, imported by packages/shared/src/search/__tests__/franco-query.test.ts
export function francoCandidates(
  token: string,
  max = FRANCO_MAX_CANDIDATES,
  minLetters = FRANCO_MIN_LETTERS_STRONG
): string[] {
  const tok = token.toLowerCase().replace(/[’`]/g, "'");
  if (!tok || tok.length > MAX_TOKEN || !/^[a-z0-9']+$/.test(tok)) return [];
  let beam: Array<[string, number]> = [['', 0]];
  for (const u of units(tok)) {
    const next: Array<[string, number]> = [];
    for (const [s, c] of beam) for (const [t, k] of u.opts) next.push([s + t, c + k]);
    next.sort((a, b) => a[1] - b[1]);
    beam = next.slice(0, BEAM);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const [s] of beam.sort((a, b) => a[1] - b[1])) {
    const f = normalizeArabicSearch(s);
    if ([...f].length < minLetters || seen.has(f)) continue;
    seen.add(f);
    out.push(f);
    if (out.length >= max) break;
  }
  return out;
}

/** 2 3 5 6 7 8 9 are Franco letters. Another digit (0 1 4) or a digit last ("mp3", "ps5", "x86", "size38") is not Franco. */
const STRONG = /^(?=.*[a-z])(?=.*[235-9])[a-z235-9]+$/;
/** A spec, not a word: digits then a unit or a model suffix ("65w", "55inch", "256gb", "8gb"). */
const SPEC =
  /^[0-9]+(?:w|v|a|g|l|m|k|kg|ml|cm|mm|gb|tb|mb|hz|inch|in|oz|lb|xl|pro|plus|max|mah|gram)$/;
/** Product families that end in a digit. */
const MODEL_FAMILY =
  /^(?:usb|hdmi|wifi|iphone|ipad|galaxy|note|mate|redmi|poco|rtx|gtx|sata|ddr|gen|xbox|pixel|reno|nova)[0-9]+$/;
/** A token that surely is Franco: letters around a Franco digit, never ending in the digit ("5atem", "7ala2" is the exception: see below). */
// pq-allow(unused-export): test seam, imported by packages/shared/src/search/__tests__/franco-query.test.ts
export function isStrongFrancoToken(tok: string): boolean {
  const t = tok.toLowerCase().replace(/['’`]/g, '');
  if (t.length < 3 || t.length > MAX_TOKEN || !STRONG.test(t) || SPEC.test(t)) return false;
  // A trailing digit is a Franco letter ("tor7", "fat7", "daf3", "7ala2") when 3+ letters stand before it; "mp3", "ps5" and "x86"
  // have fewer, and the model families below ("iphone5", "note9", "usb3") are names, not Franco.
  // Two trailing digits are a size or a number ("size38"), never one Franco letter.
  if (/[0-9]$/.test(t))
    return !/[0-9]{2}$/.test(t) && t.replace(/[0-9]/g, '').length >= 3 && !MODEL_FAMILY.test(t);
  return true;
}

/** A Latin word that could be Franco: letters only, 3+ of them. The digit words ("15", "38") and SKUs with digits are left alone. */
function isFrancoCandidateToken(tok: string): boolean {
  return /^[a-z]{3,24}$/.test(tok) || isStrongFrancoToken(tok);
}

interface WordAlternatives {
  /** One list per query word (folded): the typed word first, then its Arabic candidates and synonyms. */
  words: string[][];
  /** Some word surely is Franco (digit letters): expand even when the raw query matched something. */
  strong: boolean;
  /** At least one word has alternatives. */
  expanded: boolean;
}

/** The alternatives of every word of `raw` (at most 6 words). Latin words get Arabic candidates; known Egyptian words their synonyms. */
export function searchWordAlternatives(raw: string): WordAlternatives {
  const toks = normalizeArabicSearch(raw ?? '')
    .split(' ')
    .filter(Boolean)
    .slice(0, 6);
  // A digit letter in ANY word says the whole query is Franco: its other Latin words ("dahab" in "5atem dahab") are Franco too and
  // keep 3-letter candidates.
  const surelyFranco = toks.some(t => /^[a-z0-9']+$/.test(t) && isStrongFrancoToken(t));
  let strong = false;
  let expanded = false;
  const words = toks.map(t => {
    const syn = egyptianSynonyms(t);
    let fr: string[] = [];
    if (/^[a-z0-9']+$/.test(t) && isFrancoCandidateToken(t)) {
      fr = francoCandidates(
        t,
        FRANCO_MAX_CANDIDATES,
        surelyFranco ? FRANCO_MIN_LETTERS_STRONG : FRANCO_MIN_LETTERS_WEAK
      );
      if (fr.length > 0 && isStrongFrancoToken(t)) strong = true;
    }
    // The Egyptian synonyms of the Arabic spellings a Franco word can mean: "dabla" / "dobla" is «دبلة» (a ring), "ghwesha" is «غويشة» (a
    // bangle), so they find the products the Arabic word finds (row 971; the lexicon had only the Arabic keys).
    const viaFranco = fr.flatMap(c => egyptianSynonyms(c));
    const alts = [...new Set([...syn, ...fr, ...viaFranco])].filter(a => a !== t);
    if (alts.length > 0) expanded = true;
    return [t, ...alts];
  });
  return { words, strong, expanded };
}

interface QueryForms {
  /** Extra query strings to search AFTER the raw query. Never contains the raw query. */
  forms: string[];
  strong: boolean;
}

/** The alternatives as whole query strings (cartesian, at most FRANCO_MAX_FORMS), for an engine that can only AND plain words. */
export function searchQueryForms(raw: string): QueryForms {
  const { words, strong, expanded } = searchWordAlternatives(raw);
  if (!expanded) return { forms: [], strong };
  const n = words.filter(w => w.length > 1).length;
  const per = Math.max(2, Math.floor(Math.pow(FRANCO_MAX_FORMS, 1 / n)));
  const lists = words.map(w => w.slice(0, w.length > 1 ? per + 1 : 1));
  const rawFold = words.map(w => w[0]).join(' ');
  const forms: string[] = [];
  let acc: string[][] = [[]];
  for (const l of lists) {
    const next: string[][] = [];
    for (const a of acc) for (const x of l) next.push([...a, x]);
    acc = next.slice(0, FRANCO_MAX_FORMS * 4);
  }
  for (const combo of acc) {
    const q = combo.join(' ');
    if (q !== rawFold && !forms.includes(q)) forms.push(q);
    if (forms.length >= FRANCO_MAX_FORMS) break;
  }
  return { forms, strong };
}
