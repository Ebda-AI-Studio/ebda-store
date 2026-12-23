// @repo-wide-guard
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Metadata } from 'next';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { allPages, notFound } from '../../apps/company/src/render';
import { CreditsPage } from '../../apps/marketing/src/components/CreditsPage';
import { pageMetadata } from '../../apps/marketing/src/lib/seo';
import { SITE_PAGES } from '../../apps/marketing/src/lib/site';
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

// The source scan above cannot see a name that reaches an Arabic page through a variable. These read what the page sends.
describe('what an Arabic page sends carries no English name (NAMES-AR-WHOLE-1223)', () => {
  const NAMES = /\bEbda\b|AI Studio/;
  /** The text a person or a share card shows: tags dropped, the shown attributes kept, addresses and scripts left out. */
  const shown = (html: string) =>
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')
      .replace(
        /<[^>]*?(?:\s(?:content|alt|aria-label|title|placeholder)="([^"]*)")[^>]*>|<[^>]*>/g,
        ' $1 '
      )
      .replace(/https?:\/\/\S+|\S+@\S+|\b[\w-]+\.(?:app|com|store)\b/g, ' ');

  it('on every ebdaaistudio.com page', () => {
    const pages = [
      ...allPages().filter(p => !p.path.startsWith('/en/')),
      { path: '404', html: notFound('ar') },
    ];
    expect(pages.length).toBeGreaterThanOrEqual(6);
    expect(pages.filter(p => NAMES.test(shown(p.html))).map(p => p.path)).toEqual([]);
    expect(shown('<meta property="og:site_name" content="Ebda AI Studio">')).toMatch(NAMES);
  });

  it('in the share card and search tags of every ebda.app page', () => {
    expect(SITE_PAGES.length).toBeGreaterThan(20);
    const hits = SITE_PAGES.filter(page => {
      const m = pageMetadata('ar', page);
      const og = m.openGraph as { siteName?: string; description?: string; images?: unknown };
      const images = (og.images as { alt?: string }[]).map(i => i.alt);
      return NAMES.test(shown([og.siteName, og.description, ...images].join(' ')));
    });
    expect(hits).toEqual([]);
  });

  // The check above uses the default title and description; the pages send their own (the legal ones cut it from the text).
  it('in the tags each Arabic ebda.app page exports', async () => {
    const files = execFileSync('git', ['ls-files', '-z', 'apps/marketing/src/app/(ar)'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\0')
      .filter(f => f.endsWith('/page.tsx'));
    const hits: string[] = [];
    let seen = 0;
    for (const file of files) {
      const { metadata } = (await import(path.join(ROOT, file))) as { metadata?: Metadata };
      if (!metadata) continue; // the home takes its layout's: the default tags, checked above
      seen++;
      const og = metadata.openGraph as { title?: unknown; description?: string };
      const tags = [metadata.title, metadata.description, og.title, og.description].join(' ');
      if (NAMES.test(shown(tags))) hits.push(file);
    }
    expect(seen).toBeGreaterThan(20);
    expect(hits).toEqual([]);
  });

  it('on the credits page', () => {
    const html = renderToStaticMarkup(createElement(CreditsPage, { locale: 'ar' }));
    expect(shown(html)).not.toMatch(NAMES);
  });
});
