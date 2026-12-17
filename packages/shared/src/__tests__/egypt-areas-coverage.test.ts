import { describe, expect, it } from 'vitest';
import { placeKey } from '../commerce/area-rate';
import {
  EGYPT_GOVERNORATES,
  areasForGovernorate,
  findGovernorateByArea,
} from '../data/egypt-areas';
import { ORIGINAL_AREAS } from './egypt-areas-original';

/**
 * EGYPT-CITIES-1 guard: every governorate keeps its full list of cities and districts. A governorate with fewer areas
 * than below fails; to LOWER a number you need Ahmad (a removed area orphans stored rates and saved addresses).
 */
const EXPECTED_MIN_AREAS: Readonly<Record<string, number>> = {
  C: 44,
  GZ: 25,
  ALX: 45,
  KB: 13,
  PTS: 11,
  SUZ: 10,
  DK: 20,
  SHR: 19,
  GH: 8,
  MNF: 10,
  BH: 17,
  KFS: 13,
  DT: 11,
  IS: 8,
  FYM: 7,
  BNS: 8,
  MN: 10,
  AST: 13,
  SHG: 14,
  KN: 10,
  LX: 9,
  ASN: 11,
  BA: 8,
  WAD: 6,
  MT: 9,
  SIN: 6,
  JS: 9,
};

/** Alexandria's districts and neighbourhoods (Ahmad's list plus the qisms Arabic Wikipedia and Bosta name). */
const ALEXANDRIA = [
  'Montaza',
  'Montaza First',
  'Montaza Second',
  'East Alexandria',
  'Middle Alexandria',
  'West Alexandria',
  'Gomrok',
  'Agami',
  'Borg El Arab',
  'New Borg El Arab',
  'El Ameriya',
  'Sidi Gaber',
  'Smouha',
  'Laurent',
  'Miami',
  'Sidi Bishr',
  'Stanley',
  'Gleem',
  'Sporting',
  'Mansheya',
  'Roushdy',
  'Moharram Bek',
  'Karmouz',
  'Dekheila',
];

describe('every governorate carries its full list of areas', () => {
  it('has the 27 governorates', () => {
    expect(EGYPT_GOVERNORATES).toHaveLength(27);
    expect(Object.keys(EXPECTED_MIN_AREAS).sort()).toEqual(
      EGYPT_GOVERNORATES.map(g => g.code).sort()
    );
  });

  it.each(EGYPT_GOVERNORATES.map(g => [g.en, g] as const))(
    '%s has at least its expected areas',
    (_name, g) => {
      expect(g.areas.length, `${g.en} lost areas`).toBeGreaterThanOrEqual(
        EXPECTED_MIN_AREAS[g.code]
      );
    }
  );

  it('Alexandria lists every district (Montaza, East, Middle, West, Gomrok, Agamy, Borg El Arab, Amreya ...)', () => {
    const have = new Set(areasForGovernorate('Alexandria').map(a => a.en));
    expect(ALEXANDRIA.filter(name => !have.has(name))).toEqual([]);
  });
});

describe('no area is lost, renamed or ambiguous', () => {
  it('keeps every original area name (stored rates and saved addresses key on it)', () => {
    const missing: string[] = [];
    for (const g of EGYPT_GOVERNORATES) {
      const have = new Set(g.areas.map(a => a.en));
      for (const name of ORIGINAL_AREAS[g.code] ?? [])
        if (!have.has(name)) missing.push(`${g.en} > ${name}`);
    }
    expect(missing).toEqual([]);
    expect(Object.keys(ORIGINAL_AREAS).length).toBeGreaterThan(20);
  });

  it('every area has an English and an Arabic name', () => {
    for (const g of EGYPT_GOVERNORATES)
      for (const a of g.areas) expect(a.en.trim() && a.ar.trim(), `${g.en} > ${a.en}`).toBeTruthy();
  });

  it('English and Arabic names are unique across the country (findGovernorateByArea and the xlsx import resolve by name)', () => {
    const seenEn = new Map<string, string>();
    const seenAr = new Map<string, string>();
    const clashes: string[] = [];
    for (const g of EGYPT_GOVERNORATES) {
      for (const a of g.areas) {
        const en = a.en.toLowerCase();
        if (seenEn.has(en)) clashes.push(`en ${a.en}: ${seenEn.get(en)} / ${g.en}`);
        if (seenAr.has(a.ar)) clashes.push(`ar ${a.ar}: ${seenAr.get(a.ar)} / ${g.en}`);
        seenEn.set(en, g.en);
        seenAr.set(a.ar, g.en);
      }
    }
    expect(clashes).toEqual([]);
  });

  it('no two areas of one governorate fold to the same place key', () => {
    const clashes: string[] = [];
    for (const g of EGYPT_GOVERNORATES) {
      const seen = new Map<string, string>();
      for (const a of g.areas) {
        for (const k of [placeKey(a.en), placeKey(a.ar)]) {
          if (seen.has(k) && seen.get(k) !== a.en)
            clashes.push(`${g.en}: ${seen.get(k)} / ${a.en}`);
          seen.set(k, a.en);
        }
      }
    }
    expect(clashes).toEqual([]);
  });

  it('finds the governorate of an area, including the Alexandria one that was missing', () => {
    expect(findGovernorateByArea('Gleem')?.en).toBe('Alexandria');
    expect(findGovernorateByArea('Laurent')?.code).toBe('ALX');
  });

  it('lists Saba Basha under Alexandria (English and Arabic)', () => {
    expect(findGovernorateByArea('Saba Basha')?.code).toBe('ALX');
    const alx = areasForGovernorate('Alexandria');
    expect(alx.some(a => a.ar === 'صبا باشا')).toBe(true);
  });
});
