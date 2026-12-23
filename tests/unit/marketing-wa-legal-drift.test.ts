import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { COPY } from '../../apps/marketing/src/lib/content';

/**
 * LEGAL-1: the published Ebda Chat legal pages must equal their source (ebda-whatsapp docs/legal) minus the
 * review-pending comments and markdown markup. The source is vendored verbatim in apps/marketing/legal-source/ by
 * `node apps/marketing/scripts/import-wa-legal.mjs <docs/legal>` (re-run it whenever the source changes; it also
 * regenerates src/lib/legal-wa-*.ts). The comparison is on the word sequence, so a clause edited or dropped in
 * either copy fails here (sources verified byte-identical at ebda-whatsapp main bb3e9f0 (WA PR #25), 2026-10-26); it cannot drift silently. PINNED_SHA256 pins the vendored files to the exact versions the
 * WhatsApp session published: when they ship a new text, re-import and update the hashes together.
 */
const ROOT = path.resolve(__dirname, '../../apps/marketing/legal-source');
const DOCS = [
  ['terms', 'waTerms'],
  ['privacy', 'waPrivacy'],
  ['dpa', 'waDpa'],
] as const;
const PINNED_SHA256: Record<string, string> = {
  // LEGALNAME-ARABIC-1 (foundation pin 1216): the three-line company identity of the six texts changed with the pinned foundation copy
  // LEGAL-FACTS-1222 + LEGAL-CHAT-NOW-1222 (foundation v0.4.27): Chat terms and privacy 1.4
  // CHAT-DPA-30-1223 (foundation v0.4.29): data agreement 1.5 (Arabic) and 1.4 (English)
  'ar/whatsapp-terms': '5175372ed00498aeb9f70f188de03f355a4de93962db4974ab5977ca0a6815c8',
  'ar/whatsapp-privacy': '0da07fd598929e9c55a19805a7433066630f74668d002b9efceb851c6428a048',
  'ar/whatsapp-dpa': '19506e36c0e574dd4eab8f15edbff21a211e574ca55419adb3b60a6fd5bf6665',
  'en/whatsapp-terms': 'b1ab2d7d600f7d602bc1cc1312dd86fa208cfa83c76ee355bfff7f5cd24c5cda',
  'en/whatsapp-privacy': 'fbc3a2c092f634ef13e6790d2e97bf1bde76d240169472021d5d3bf0ffc9571e',
  'en/whatsapp-dpa': '525f3501a37b44f2d0c633129a02c15ae99964d7722a1a226f8a8b6a5cf5c555',
};
const PREVAILS = /^(Arabic version prevails\.|النسخة العربية هي الحاكمة\.)$/;
const tokens = (t: string) => t.match(/[\p{L}\p{N}]+/gu) ?? [];

function sourceTokens(raw: string): string[] {
  const body = raw.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/<!--[\s\S]*?-->/g, '');
  return tokens(
    body
      .split('\n')
      .filter(l => !PREVAILS.test(l.trim()))
      .join('\n')
  );
}

describe('published Ebda Chat legal pages equal their vendored source', () => {
  for (const lang of ['ar', 'en'] as const)
    for (const [file, key] of DOCS) {
      it(`${lang} whatsapp-${file}`, () => {
        const raw = readFileSync(path.join(ROOT, lang, `whatsapp-${file}.md`), 'utf8');
        const doc = COPY[lang].legalPages[key];
        const overview = lang === 'ar' ? 'نظرة عامة' : 'Overview';
        const MARK =
          lang === 'ar' ? '[مبدئي، قيد المراجعة القانونية]' : '[Provisional, under legal review]';
        const pending = (raw.match(/<!--\s*PENDING LEGAL REVIEW/g) ?? []).length;
        const published = tokens(
          [doc.title, ...doc.sections.flatMap(s => [s.h === overview ? '' : s.h, ...s.p])]
            .join('\n')
            .split(MARK)
            .join('')
        );
        expect(published).toEqual(sourceTokens(raw));
        // DOC-3: every clause the source marks PENDING LEGAL REVIEW is published visibly provisional, never as final
        const allText = doc.sections.flatMap(s => s.p).join('\n');
        expect(allText.split(MARK).length - 1, 'one visible marker per pending clause').toBe(
          pending
        );
        if (pending)
          expect(
            doc.note,
            'a document with provisional clauses says so under its title'
          ).toBeTruthy();
        expect(doc.meta?.publishedAt).toBe(/^updated:\s*(\S+)/m.exec(raw)?.[1]);
        expect(JSON.stringify(doc)).not.toMatch(/PENDING|<!--/); // the raw HTML comment never reaches the page
      });
    }

  it('the vendored source is the exact file the WhatsApp session signed off (pinned sha256)', () => {
    for (const [name, sha] of Object.entries(PINNED_SHA256))
      expect(
        createHash('sha256')
          .update(readFileSync(path.join(ROOT, `${name}.md`)))
          .digest('hex'),
        name
      ).toBe(sha);
  });

  it('negative control: dropping one word from the source is detected', () => {
    const raw = readFileSync(path.join(ROOT, 'en', 'whatsapp-terms.md'), 'utf8');
    expect(sourceTokens(raw.replace('Your account', 'Account'))).not.toEqual(sourceTokens(raw));
  });

  it('the 6.4.1 package clause is published', () => {
    expect(JSON.stringify(COPY.en.legalPages.waTerms)).toContain('6.4.1');
    expect(JSON.stringify(COPY.ar.legalPages.waTerms)).toContain('6.4.1');
  });
});
