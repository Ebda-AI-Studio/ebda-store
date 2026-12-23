/**
 * NAME-AR-AI-STUDIO-1223: the Arabic company name the sites show is «ابدأ AI Studio». The old name (full or shortened, with or without the
 * alef) may not come back anywhere in apps, packages or scripts, except the places listed below. The registered legal name
 * («ابدأ ستوديو لتكنولوجيا المعلومات») is another name and never changes. Legal text is approved separately and still says the old name.
 */
// @repo-wide-guard
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BRAND,
  COMPANY_ALTERNATE_NAMES_AR,
  FORMER_COMPANY_NAME_AR,
} from '../../packages/shared/src/brand/index';
import {
  LEGAL_DOC_KEYS,
  LEGAL_NAME_AR_DATE,
  LEGAL_POLICIES,
  currentLegalVersion,
} from '../../packages/shared/src/legal';
import { LEGAL_AR } from '../../apps/marketing/src/lib/legal-ar';

const ROOT = path.resolve(__dirname, '../..');
const OLD_NAME = /ابدأ\s+(?:ستوديو|استوديو)(?!\s+(?:لتكنولوجيا المعلومات|للتسعير))/g;
const count = (text: string) => text.match(OLD_NAME)?.length ?? 0;

/** file -> how many times the old name is allowed there. An entry that no longer matches fails too, so the list only shrinks on purpose. */
const SEARCH_ONLY: Record<string, number> = {
  // FORMER_COMPANY_NAME_AR: the second alternate name in structured data (NAME-SEARCH-1223), read by nothing else
  'packages/shared/src/brand/index.ts': 1,
};
const shipped = execFileSync('git', ['ls-files', '-z', '--', 'apps', 'packages', 'scripts'], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 32 * 1024 * 1024,
})
  .split('\0')
  .filter(f => /\.(ts|tsx|js|mjs|cjs|json|md|mdx|txt|html|css|svg|webmanifest|py)$/.test(f))
  .filter(f => !/(^|\/)(test|tests|__tests__)\/|\.(test|spec)\./.test(f));

describe('the old Arabic company name stays gone', () => {
  it('scans the shipped sources', () => expect(shipped.length).toBeGreaterThan(1000));

  it('appears only in the listed places, exactly as often as listed', () => {
    const found: Record<string, number> = {};
    for (const f of shipped) {
      const n = count(readFileSync(path.join(ROOT, f), 'utf8'));
      if (n) found[f] = n;
    }
    expect(found).toEqual(SEARCH_ONLY);
  });

  it('the guard bites, and lets the other names through', () => {
    expect(count('من ابدأ ستوديو للذكاء الاصطناعي')).toBe(1);
    expect(count('ارجع لابدأ ستوديو')).toBe(1);
    expect(count('ابدأ استوديو')).toBe(1);
    expect(count('ابدأ ستوديو لتكنولوجيا المعلومات')).toBe(0);
    expect(count('ابدأ AI Studio')).toBe(0);
  });
});

describe('the legal pages carry the new name and a new version (LEGAL-NAME-AR-1223)', () => {
  const legal = JSON.stringify(LEGAL_AR);
  it('they print the new "known as" name next to the unchanged registered name, never the old one', () => {
    expect(legal).toContain(
      `${BRAND.company.legalFullNameAr}، المعروفة باسم ${BRAND.company.shortNameAr}، ومقرها`
    );
    expect(legal).toContain(
      `ابدأ ستور مملوكة ل${BRAND.company.legalFullNameAr}، المعروفة باسم ${BRAND.company.shortNameAr}،`
    );
    expect(count(legal)).toBe(0);
    expect(BRAND.company.legalFullNameAr).toContain('ابدأ ستوديو لتكنولوجيا المعلومات');
  });

  it('every acceptance document and the refund policy are re-versioned on the one date, without a notice', () => {
    for (const key of LEGAL_DOC_KEYS) {
      expect(currentLegalVersion(LEGAL_POLICIES, key), key).toMatchObject({
        publishedAt: LEGAL_NAME_AR_DATE,
        effectiveAt: LEGAL_NAME_AR_DATE,
        material: false,
        feeChange: false,
      });
    }
    expect(LEGAL_AR.refund.meta?.publishedAt).toBe(LEGAL_NAME_AR_DATE);
  });

  it('search data names the company by its new name first and its earlier one second', () => {
    expect(COMPANY_ALTERNATE_NAMES_AR).toEqual([BRAND.company.shortNameAr, FORMER_COMPANY_NAME_AR]);
  });
});
