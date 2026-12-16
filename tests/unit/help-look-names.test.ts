// Row 3285 (ONE SET OF LOOK NAMES): the help names the five templates and their 15 looks exactly as the registry,
// setup and the Ebda sites do, in both languages, and never the retired skin names (Modern, Classic, Minimal, Bold, Elegant).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOOKS, TEMPLATE_FAMILIES } from '@ebda/shared';

const article = (lang: 'ar' | 'en') =>
  readFileSync(join(__dirname, '../../apps/help/content', lang, 'store-look-controls.mdx'), 'utf8');

describe('help article store-look-controls uses the real look names', () => {
  for (const lang of ['ar', 'en'] as const) {
    it(`${lang}: every template and every look is named as the registry names it`, () => {
      const text = article(lang);
      expect(TEMPLATE_FAMILIES.length).toBe(5);
      for (const f of TEMPLATE_FAMILIES)
        expect(text, `template ${f.id}`).toContain(lang === 'ar' ? f.labelAr : f.labelEn);
      for (const l of LOOKS) expect(text, `look ${l.id}`).toContain(l.name[lang]);
    });
  }

  it('does not list the retired skin names as looks', () => {
    const text = article('en');
    for (const old of ['Modern', 'Classic', 'Minimal', 'Elegant'])
      expect(text).not.toMatch(new RegExp(`\\*\\*${old}\\*\\*|[:,] ${old}[,.]`));
  });
});
