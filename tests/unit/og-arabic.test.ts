import { describe, expect, it } from 'vitest';
import { ogLine } from '../../apps/web/src/lib/og-arabic';

/** Letters the renderer would try to shape itself, and throw on: none may reach it. */
const UNSHAPED = /[ء-يٱ-ۓ]/;

describe('Arabic on the /og card', () => {
  it('leaves text with no right-to-left letter exactly as it is', () => {
    expect(ogLine('Nile  Store 2024')).toEqual({ rtl: false, words: ['Nile  Store 2024'] });
  });

  it.each([
    'القاضى',
    'لأدوات',
    'الأسماك',
    'محل الله',
    'بيت العطور',
    'مكتبة النور',
    'متجر أميرة',
    'عَالَمُ الهدايا',
    'سـوبر ماركت چيڤا',
    'محل (الأصلي)، فرع ٢',
  ])('gives %s as joined letters only', name => {
    const line = ogLine(name)!;
    expect(line.rtl).toBe(true);
    expect(line.words.join(' ')).not.toMatch(UNSHAPED);
  });

  it('joins and turns round: initial, medial and final forms in screen order', () => {
    // beh yeh teh: initial, medial, final; written last letter first.
    expect(ogLine('بيت')!.words).toEqual(['ﺖﻴﺑ']);
    // A letter that joins only backwards ends the group: dal, then reh alone.
    expect(ogLine('در')!.words).toEqual(['ﺭﺩ']);
  });

  it('draws lam and alef as one letter', () => {
    expect(ogLine('لا')!.words).toEqual(['ﻻ']);
    expect(ogLine('بلا')!.words).toEqual(['ﻼﺑ']);
  });

  it('keeps Latin words and digits in their own order, on the side the line reads', () => {
    expect(ogLine('مكتبة Nile Books 2024')).toEqual({
      rtl: true,
      words: [ogLine('مكتبة')!.words[0], 'Nile Books 2024'],
    });
    const latinFirst = ogLine('Nile بيت العطور')!;
    expect(latinFirst.rtl).toBe(false);
    expect(latinFirst.words).toEqual([
      'Nile',
      `${ogLine('العطور')!.words[0]} ${ogLine('بيت')!.words[0]}`,
    ]);
  });

  it('turns « » round with the line', () => {
    const [first, second] = ogLine('«بيت العطور»')!.words;
    expect(first!.endsWith('»')).toBe(true);
    expect(second!.startsWith('«')).toBe(true);
  });

  it.each([
    ['3.5كجم', '3.5'],
    ['بيتCafé', 'Café'],
    ['محل24/7', '24/7'],
  ])("keeps %s's Latin and digits in their own order", (name, kept) => {
    expect(ogLine(name)!.words.join(' ')).toContain(kept);
  });

  // The expected orders are what Chromium shows for dir="auto".
  it.each([
    ['Nile بيت - العطور', ['Nile', 'العطور', '-', 'بيت']],
    ['Nile مكتبة 2024', ['Nile', '2024', 'مكتبة']],
    ['متجر - Nile', ['Nile', '-', 'متجر']],
    ['متجر 2024 فرع', ['فرع', '2024', 'متجر']],
  ])('orders %s as a browser does', (name, onScreen) => {
    const { rtl, words } = ogLine(name)!;
    const seen = (rtl ? [...words].reverse() : words).join(' ').split(' ');
    const read = (w: string) => (/[ﭐ-﻿]/.test(w) ? [...w].reverse().join('').normalize('NFKC') : w);
    expect(seen.map(read)).toEqual(onScreen);
  });

  it('gives up on a script it cannot draw', () => {
    expect(ogLine('שלום')).toBeNull();
  });
});

describe('the table of letter forms', () => {
  it('has each letter where Unicode puts it (every isolated form reads back as its letter)', () => {
    for (const letter of 'ءآأؤإئابةتثجحخدذرزسشصضطظعغفقكلمنهوىي') {
      expect(ogLine(letter)!.words[0]!.normalize('NFKC'), letter).toBe(letter);
    }
  });
});
