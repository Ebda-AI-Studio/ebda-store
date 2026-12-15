import { describe, expect, it } from 'vitest';
import en from '../../../../../../i18n/messages/en.json';
import ar from '../../../../../../i18n/messages/ar.json';

type Tree = { [k: string]: string | Tree };
const reasons = (m: unknown) =>
  (((m as Tree).bulk as Tree).catalogImport as Tree).review as Tree & { refusedReasons: Tree };

/** Every code the publish route can refuse a product with (catalog-import.service.ts), plus the fallback. */
const CODES = [
  'NOT_DRAFT',
  'NAME_MISSING',
  'PRICE_MISSING',
  'FLAG_UNACKNOWLEDGED',
  'IMPORT_PRICES_NOT_CONFIRMED',
  'GENERIC',
];

describe('publish: why a product was not published', () => {
  it.each([
    ['en', en],
    ['ar', ar],
  ])('%s: every refusal code has a plain sentence, none is a bare code', (_l, m) => {
    const r = reasons(m).refusedReasons;
    for (const c of CODES) {
      expect(typeof r[c], c).toBe('string');
      expect(r[c] as string, c).not.toMatch(/^[A-Z_]{4,}$/);
    }
    expect(Object.keys(r).sort()).toEqual([...CODES].sort());
  });
});
