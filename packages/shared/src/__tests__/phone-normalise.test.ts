import { describe, expect, it } from 'vitest';
import {
  isBlankPhone,
  isPlausiblePhone,
  isUnchangedLegacyPhone,
  normalizePhone,
  phoneClearableSchema,
  phoneOrBlankSchema,
  phoneBlankClearsSchema,
  phoneMatchKey,
  phoneSchema,
} from '../schemas/phone';

// raw input -> the stored form; null = rejected after normalising
const TABLE: Array<[string, string | null]> = [
  ['0100 123 4567', '01001234567'],
  ['+20 100 123 4567', '+201001234567'],
  ['0020100 123 4567', '+201001234567'],
  ['٠١٠٠١٢٣٤٥٦٧', '01001234567'],
  ['۰۱۰۰۱۲۳۴۵۶۷', '01001234567'],
  ['(010) 0123-4567', '01001234567'],
  ['01001234567 ext 2', '01001234567'],
  ['01001234567 x2', '01001234567'],
  ['0100 123 4567 داخلي ٢', '01001234567'],
  ['01001234567 (call after 5pm)', '01001234567'],
  ['+1 (415) 555-2671', '+14155552671'],
  ['0044 20 7946 0958', '+442079460958'],
  ['‎+20 100 123 4567‏', '+201001234567'],
  ['‪٠١٠٠١٢٣٤٥٦٧‬', '01001234567'],
  ['  01001234567  ', '01001234567'],
  ['++201001234567', '+201001234567'],
  ['(+20) 100 123 4567', '+201001234567'],
  ['(+20)1001234567', '+201001234567'],
  ['(0020) 100 123 4567', '+201001234567'],
  ['+(20) 100 123 4567', '+201001234567'],
  ['  - (010) 0123-4567', '01001234567'],
  ['+20 (0) 100 123 4567', '+201001234567'],
  ['+20 0100 123 4567', '+201001234567'],
  ['0020 0100 123 4567', '+201001234567'],
  ['12345', null],
  ['call me', null],
  ['ahmad', null],
  ['a@b.com', null],
  ['0100 abc 4567', null],
  ['tel 01001234567', null],
  ['+++', null],
  ['1234567890123456', null],
];

describe('normalizePhone / isPlausiblePhone table', () => {
  for (const [raw, want] of TABLE) {
    it(`${JSON.stringify(raw)} -> ${want === null ? 'rejected' : want}`, () => {
      if (want === null) {
        expect(isPlausiblePhone(raw)).toBe(false);
        expect(phoneSchema.safeParse(raw).success).toBe(false);
      } else {
        expect(normalizePhone(raw)).toBe(want);
        expect(isPlausiblePhone(raw)).toBe(true);
        expect(phoneSchema.parse(raw)).toBe(want);
        expect(phoneOrBlankSchema.parse(raw)).toBe(want);
      }
    });
  }

  it('an Egyptian mobile always passes, in every spelling', () => {
    for (const raw of [
      '01001234567',
      '01101234567',
      '01201234567',
      '01501234567',
      '+201001234567',
      '201001234567',
    ]) {
      expect(isPlausiblePhone(raw), raw).toBe(true);
    }
  });
});

describe('blank handling', () => {
  for (const blank of ['', '   ', '‎', ' \t\n']) {
    it(`${JSON.stringify(blank)} is blank`, () => {
      expect(isBlankPhone(blank)).toBe(true);
      expect(phoneOrBlankSchema.parse(blank)).toBeUndefined();
      expect(phoneClearableSchema.parse(blank)).toBeNull();
      const r = phoneSchema.safeParse(blank);
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues[0]?.message).toBe('Phone number is required');
    });
  }
  it('a rejected value says Invalid phone number and never carries the raw input (the error handler logs issues)', () => {
    const r = phoneSchema.safeParse('call me');
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0]?.message).toBe('Invalid phone number');
      expect(JSON.stringify(r.error.issues)).not.toContain('call me');
    }
  });
  it('a note after the number may be long, the raw text is capped at 120', () => {
    expect(phoneSchema.safeParse(`01001234567 ${'x'.repeat(60)}`).success).toBe(true);
    expect(phoneSchema.safeParse(`01001234567 ${'x'.repeat(200)}`).success).toBe(false);
  });
});

describe('isUnchangedLegacyPhone', () => {
  it('an invalid stored value sent back as-is is unchanged', () => {
    expect(isUnchangedLegacyPhone('call after 5', 'call after 5')).toBe(true);
    expect(isUnchangedLegacyPhone(' 12345 ', '12345')).toBe(true);
  });
  it('a different value, a valid value or a blank is not', () => {
    expect(isUnchangedLegacyPhone('12346', '12345')).toBe(false);
    expect(isUnchangedLegacyPhone('01001234567', '01001234567')).toBe(false);
    expect(isUnchangedLegacyPhone('', '')).toBe(false);
    expect(isUnchangedLegacyPhone('12345', null)).toBe(false);
  });
});

describe('length cap is one rule for client and server', () => {
  it('isPlausiblePhone refuses what the schemas refuse (> 120 chars raw)', () => {
    const long = `01001234567 ${'x'.repeat(200)}`;
    expect(isPlausiblePhone(long)).toBe(false);
    expect(phoneSchema.safeParse(long).success).toBe(false);
  });
});

describe('phoneBlankClearsSchema (customer profile)', () => {
  it("blank is '' (clear), a messy number is normalised, junk is refused", () => {
    expect(phoneBlankClearsSchema.parse('   ')).toBe('');
    expect(phoneBlankClearsSchema.parse('٠١٠٠ ١٢٣ ٤٥٦٧')).toBe('01001234567');
    expect(phoneBlankClearsSchema.safeParse('abc').success).toBe(false);
  });
});

describe('phoneMatchKey (guest lookups)', () => {
  it('a foreign number typed 0044 matches the + form and the legacy 0044 form', () => {
    const k = phoneMatchKey('0044 20 7946 0958');
    expect(k).toBe(phoneMatchKey('+442079460958'));
    expect(k).toBe(phoneMatchKey('00442079460958'));
  });
  it('Egyptian spellings still meet at E.164', () => {
    expect(phoneMatchKey('01001234567')).toBe(phoneMatchKey('0020 100 123 4567'));
  });
  it('different numbers differ, blank is empty', () => {
    expect(phoneMatchKey('+442079460958')).not.toBe(phoneMatchKey('+442079460959'));
    expect(phoneMatchKey('')).toBe('');
  });
});
