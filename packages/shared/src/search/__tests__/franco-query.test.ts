import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  francoCandidates,
  isStrongFrancoToken,
  searchQueryForms,
  searchWordAlternatives,
} from '../franco-query';
import { egyptianSynonymKeys, egyptianSynonyms } from '../egyptian-synonyms';
import { normalizeArabicSearch } from '../arabic-normalize';

/** What the engine searches for a typed word (strong words 3+ letters, others 4+). */
const searched = (franco: string): string[] => searchWordAlternatives(franco).words[0]!.slice(1);
const has = (franco: string, arabic: string) =>
  searched(franco).includes(normalizeArabicSearch(arabic));

describe('francoCandidates', () => {
  it('turns the audited Franco queries into the Arabic word', () => {
    expect(has('5atem', 'خاتم')).toBe(true);
    expect(has('7ala2', 'حلق')).toBe(true);
    expect(has('silsila', 'سلسلة')).toBe(true);
    expect(has('3abaya', 'عباية')).toBe(true);
    expect(has('tar7a', 'طرحة')).toBe(true);
    expect(has('eswera', 'اسورة')).toBe(true);
    expect(has('3oud', 'عود')).toBe(true);
    expect(has('gebna', 'جبنة')).toBe(true);
  });
  it('handles digraphs, dotted digits and doubled letters', () => {
    expect(has('khatem', 'خاتم')).toBe(true);
    expect(has('shanta', 'شنطة')).toBe(true);
    expect(has("3'aly", 'غالي')).toBe(true);
    expect(has('sho3l', 'شعل')).toBe(true);
  });
  it('is bounded and deterministic', () => {
    const a = francoCandidates('5atem');
    expect(a.length).toBeLessThanOrEqual(24);
    expect(francoCandidates('5atem')).toEqual(a);
    expect(francoCandidates('x'.repeat(40))).toEqual([]);
    expect(francoCandidates('')).toEqual([]);
    expect(francoCandidates('ab-12')).toEqual([]);
  });
  it('keeps every candidate to at least the asked number of letters', () => {
    expect(francoCandidates('shal', 24, 3).some(c => [...c].length === 3)).toBe(true);
    expect(francoCandidates('shal', 24, 4).every(c => [...c].length >= 4)).toBe(true);
  });
});

describe('a Franco spelling finds what its Arabic word finds (row 971: dabla / dobla / ghwesha)', () => {
  it('"dabla" and "dobla" (دبلة) search a ring, "ghwesha" (غويشة) a bangle', () => {
    for (const w of ['dabla', 'dobla']) expect(searchQueryForms(w).forms).toContain('خاتم');
    expect(searchQueryForms('ghwesha').forms).toContain('سوار');
    expect(searchQueryForms('ghwesha').forms).toContain(normalizeArabicSearch('أسورة'));
  });
  it('a Franco word with no synonym gains nothing extra (khatem stays only its spellings)', () => {
    expect(searchQueryForms('khatem').forms).toContain('خاتم');
    expect(searchQueryForms('khatem').forms.every(f => !/bangle|bracelet/.test(f))).toBe(true);
  });
});

describe('what is Franco and what is left alone', () => {
  it('a digit letter inside a word is surely Franco', () => {
    for (const t of [
      '5atem',
      '7ala2',
      '3abaya',
      'tar7a',
      'sha7en',
      'sama3a',
      'tor7',
      'daf3',
      'far7',
    ])
      expect(isStrongFrancoToken(t), t).toBe(true);
  });
  it('model codes, sizes and numbers are never surely Franco', () => {
    for (const t of [
      '15',
      '38',
      'mp3',
      'ps5',
      'x86',
      'h264',
      'a15',
      '4k',
      'size38',
      'ab-1234',
      's24',
      'xl2',
      '65w',
      '55inch',
      '256gb',
      '1kg',
      '330ml',
    ])
      expect(isStrongFrancoToken(t), t).toBe(false);
  });
  it('numbers, sizes and SKUs get no alternatives; English words only weak ones', () => {
    for (const q of ['15', 'size 38', '65w', 'mp3', 'AB-1234', 'ps5', '330ml']) {
      const w = searchWordAlternatives(q);
      expect(w.strong, q).toBe(false);
    }
    expect(searchWordAlternatives('15').expanded).toBe(false);
    expect(searchWordAlternatives('iphone 15').words[1]).toEqual(['15']);
    expect(searchWordAlternatives('iphone').strong).toBe(false);
  });
  it('7up is the only odd one: it reads as Franco but the engine only appends after the typed hits', () => {
    expect(searchWordAlternatives('7up').strong).toBe(true);
  });
  it('Arabic words get nothing but synonyms', () => {
    expect(searchWordAlternatives('خاتم').expanded).toBe(false);
    expect(searchWordAlternatives('دبلة').expanded).toBe(true);
  });
});

describe('searchQueryForms', () => {
  it('never contains the typed query and stays within the cap', () => {
    for (const q of ['5atem', '5atem dahab', '3abaya souda kitan', 'iphone 15', 'دبلة دهب']) {
      const { forms } = searchQueryForms(q);
      expect(forms.length, q).toBeLessThanOrEqual(16);
      expect(forms, q).not.toContain(normalizeArabicSearch(q));
    }
  });
  it('keeps the other words of a mixed query', () => {
    const { forms } = searchQueryForms('5atem 18k');
    expect(forms.length).toBeGreaterThan(0);
    expect(forms.every(f => f.endsWith(' 18k'))).toBe(true);
    expect(forms.some(f => f.startsWith('خاتم '))).toBe(true);
  });
});

describe('Egyptian synonyms', () => {
  it('maps the audited misses to the standard words', () => {
    expect(egyptianSynonyms(normalizeArabicSearch('دبلة'))).toContain('خاتم');
    expect(egyptianSynonyms(normalizeArabicSearch('غويشة'))).toContain('اسوره');
  });
  it('has no English value short enough to sit inside another word', () => {
    for (const k of egyptianSynonymKeys())
      for (const v of egyptianSynonyms(k))
        if (/^[a-z ]+$/.test(v))
          expect(v.replace(/ /g, '').length, `${k} -> ${v}`).toBeGreaterThanOrEqual(5);
  });
  it('keeps the list small', () => {
    expect(egyptianSynonymKeys().length).toBeLessThan(80);
  });
});

// The 264-term collection of Franco spellings shoppers use (tests/search-eval/franco-vocab.json, each with cited sources).
// A spelling hits when one of its candidates is a substring of the folded MSA or Egyptian word, which is exactly how the index
// matches. English loanwords (jeans, casual) are in the collection and are not Franco: they are the digit-free share, which the
// floor below accepts. FLOORS are measured (2026-12-07, 24 candidates) minus a small margin; a drop fails the test.
describe('recall on the Franco vocabulary', () => {
  const vocab = JSON.parse(
    readFileSync(resolve(__dirname, '../../../../../tests/search-eval/franco-vocab.json'), 'utf8')
  ) as {
    terms: Array<{ msa: string; egyptian: string[]; franco: string[]; franco_seen: string[] }>;
  };
  // Each Franco PHRASE is searched whole (a digit letter in one word makes the other words Franco too), and every word of it must
  // reach an Arabic word of the doc: that is what the engine does.
  const score = (pick: (w: string, seen: boolean) => boolean) => {
    let n = 0;
    let hit = 0;
    for (const t of vocab.terms) {
      const doc = normalizeArabicSearch([t.msa, ...t.egyptian].join(' '));
      const seen = new Set(t.franco_seen);
      for (const f of t.franco) {
        const words = searchWordAlternatives(f).words;
        f.split(' ').forEach((w, i) => {
          if (w.length < 3 || !/^[a-z0-9']+$/.test(w) || !pick(w, seen.has(f))) return;
          n++;
          if ((words[i] ?? []).slice(1).some(c => doc.includes(c))) hit++;
        });
      }
    }
    return { n, rate: hit / n };
  };
  it('digit spellings (3 5 7 ...) reach the Arabic word', () => {
    const r = score(w => /[235-9]/.test(w));
    expect(r.n).toBeGreaterThan(200);
    expect(r.rate).toBeGreaterThanOrEqual(0.9);
  });
  it('spellings seen verbatim at a cited source reach the Arabic word (loanwords included)', () => {
    const r = score((_w, seen) => seen);
    expect(r.n).toBeGreaterThan(80);
    expect(r.rate).toBeGreaterThanOrEqual(0.7); // measured 0.75: 3-letter Arabic words typed without a digit (shal) are the vector leg's job
  });
});

// An independent set: the 73 spellings of 20 product words that PR #886 (another session) wrote by hand for its stored-spellings
// idea; it measured 39/73 (53 %) for that approach. Here a spelling hits when a candidate is a substring of the folded Arabic word.
const MEASURED_886 = 0.8; // measured 62/73 = 85 % on 2026-12-07
describe('recall on the #886 hand-written shopper set', () => {
  const RECALL: Array<[string, string[]]> = [
    ['إسورة', ['eswera', 'aswera', 'eswra', 'aswara', 'asora', 'eswara']],
    ['اسورة', ['eswera', 'aswera', 'aswara']],
    ['شنطة', ['shanta', 'shanta', 'shanta', 'shenta']],
    ['عباية', ['3abaya', 'abaya', 'abaia', '3abaia']],
    ['جزمة', ['gazma', 'gezma', 'gozma']],
    ['كوتشي', ['kotshy', 'kotshi', 'kutshi', 'koshy']],
    ['حلق', ['7alaq', '7ala2', 'halaq', 'hala2']],
    ['خاتم', ['5atem', 'khatem', 'khatam', '5atam']],
    ['سلسلة', ['selsela', 'silsila', 'selsla', 'silsela']],
    ['طرحة', ['tarha', 'terha', '6arha']],
    ['فستان', ['fostan', 'fustan', 'fesstan', 'fostan']],
    ['قميص', ['2ameis', 'a2mis', 'qamis', '2amis']],
    ['بنطلون', ['pantalon', 'bantalon', 'bantaloon']],
    ['ساعة', ['sa3a', 'saa', 'sa3ah']],
    ['نظارة', ['nadara', 'nazara', 'nazzara']],
    ['حقيبة', ['7a2iba', 'haqiba', 'ha2eba']],
    ['محفظة', ['ma7fa6a', 'mahfaza', 'mahfazah', 'mo7faza']],
    ['جاكيت', ['jacket', 'gaket', 'jaket']],
    ['بيجامة', ['bijama', 'pijama', 'bejama', 'bigama']],
    ['شبشب', ['shebsheb', 'shibshib', 'shobshob']],
  ];
  it('reaches the Arabic word for most spellings, with no stored word at all', () => {
    let hit = 0;
    let n = 0;
    for (const [word, qs] of RECALL)
      for (const q of qs) {
        n++;
        if (searched(q).some(c => normalizeArabicSearch(word).includes(c))) hit++;
      }
    expect(n).toBe(73);
    expect(hit / n).toBeGreaterThanOrEqual(MEASURED_886);
  });
});

describe('the storefront bundle does not carry the Franco tables', () => {
  // The web Worker imports the shared barrel; the Franco forms and the Egyptian synonym table are for the API and the StoreDO only
  // and reach them through `@ebda/shared/search-franco` (they cost ~12 KB of the web bundle, which has a fixed budget).
  it('the search barrel does not re-export them', () => {
    const barrel = readFileSync(resolve(__dirname, '../index.ts'), 'utf8');
    expect(barrel).not.toMatch(/franco-query|egyptian-synonyms/);
  });
});
