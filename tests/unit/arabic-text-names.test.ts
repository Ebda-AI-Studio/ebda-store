// @repo-wide-guard
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { englishNames, SHORT_COMPANY_NAME } from '../helpers/english-names';

const ROOT = path.resolve(__dirname, '../..');
const PROSE = /^apps\/(help\/(content|wa-source)|docs\/(content(\/whatsapp)?|wa-source))\/ar\//;
// The vendored foundation changes by a foundation release.
const SKIP = /\/foundation\/|\.(test|spec)\.|__snapshots__|\/(test|tests)\//;

describe('Arabic text names the company and products in Arabic (NAMES-AR-WHOLE-1223)', () => {
  const files = execFileSync('git', ['ls-files', '-z', 'apps', 'packages/shared/src'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(f => /\.(md|mdx|json|ts|tsx)$/.test(f) && !SKIP.test(f));

  // The one English name kept inside Arabic legal text: the definition of the service's name.
  const DEFINITION = '«ابدأ ستور» (Ebda Store)';
  const read = (f: string) =>
    readFileSync(path.join(ROOT, f), 'utf8').replace(DEFINITION, '«ابدأ ستور»');

  it('nowhere shows an English name inside Arabic text', () => {
    expect(files.length).toBeGreaterThan(500);
    const hits = files.flatMap(f => englishNames(read(f), PROSE.test(f)).map(n => `${f}:${n}`));
    expect(hits).toEqual([]);
  });

  it('writes the company name in full, everywhere', () => {
    expect(files.flatMap(f => (read(f).match(SHORT_COMPANY_NAME) ? [f] : []))).toEqual([]);
    expect('ارجع لابدأ ستوديو'.match(SHORT_COMPANY_NAME)).toHaveLength(1);
    expect(
      'ابدأ ستوديو للذكاء الاصطناعي، ابدأ ستوديو لتكنولوجيا المعلومات'.match(SHORT_COMPANY_NAME)
    ).toBeNull();
  });

  it('bites, and passes the named exceptions', () => {
    expect(englishNames("ar: 'Ebda Chat مش متوصّل',", false)).toEqual([1]);
    expect(englishNames('"hint": "طلبك عند فريق Ebda Store."', false)).toEqual([1]);
    expect(englishNames('# Ebda Store', true)).toEqual([1]);
    expect(
      englishNames('const AR = `فريق ${BRAND.product.nameEn} رفضه بعد المراجعة`;', false)
    ).toEqual([1]);
    expect(
      englishNames('const AR = `فريق ${BRAND.product.nameAr} رفضه بعد المراجعة`;', false)
    ).toEqual([]);
    expect(
      englishNames(
        'subject: `تحديث في سياسات ${BRAND.product.nameAr} · ${BRAND.product.nameEn} policy update`,',
        false
      )
    ).toEqual([]);
    expect(
      englishNames("title: { en: 'Ebda Chat is not connected', ar: 'ابدأ شات مش متوصّل' },", false)
    ).toEqual([]);
    expect(
      englishNames('\'Send a message to the Ebda Store team ("ابعت للدعم").\',', false)
    ).toEqual([]);
    expect(
      englishNames('افتح https://ebda.app أو `Ebda Store` من WhatsApp Business', true)
    ).toEqual([]);
  });
});
