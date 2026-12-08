/**
 * SITES-NO-CRM-ERP-1 (Ahmad, 2026-12-08): Ebda CRM and Ebda ERP are not named in the header, menu or footer of any public
 * site (ebda.app, help, docs, status), in Arabic or English, nor in the files search engines and assistants read, nor on the
 * company site. A general "ERP" in a help article (the merchant's own system) is not a product name and stays.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Footer } from '../../apps/marketing/src/components/Footer';
import { Header } from '../../apps/marketing/src/components/Header';
import type { PageSlug } from '../../apps/marketing/src/lib/site';
import {
  siteBarHtml,
  siteFooterHtml,
  siteNavHtml,
  siteNavMap,
} from '../../packages/shared/src/brand';

const ROOT = path.resolve(__dirname, '../..');
const NAMES = /\b(CRM|ERP)\b|\/\/(crm|erp)\./i;

describe('Ebda CRM and Ebda ERP are not in the public navigation', () => {
  for (const lang of ['ar', 'en'] as const) {
    it(`${lang}: ebda.app header, menu and footer`, () => {
      for (const page of ['', 'whatsapp', 'about', 'features', 'contact'] as PageSlug[])
        expect(
          renderToStaticMarkup(<Header locale={lang} page={page} />),
          `header /${page}`
        ).not.toMatch(NAMES);
      expect(renderToStaticMarkup(<Footer locale={lang} />)).not.toMatch(NAMES);
    });
    it(`${lang}: help, docs and status header, menu, second bar, 404 map and footer`, () => {
      for (const site of ['help', 'docs', 'status'] as const)
        expect(siteNavHtml(lang, site) + siteBarHtml(lang, site), site).not.toMatch(NAMES);
      expect(JSON.stringify(siteNavMap(lang))).not.toMatch(NAMES);
      expect(siteFooterHtml(lang, '', 2026)).not.toMatch(NAMES);
    });
  }

  it('llms.txt and llms-full.txt', () => {
    for (const f of ['llms.txt', 'llms-full.txt'])
      expect(readFileSync(path.join(ROOT, 'apps/marketing/public', f), 'utf8'), f).not.toMatch(
        /(Ebda|ابدأ) (CRM|ERP)/
      );
  });

  it('the company site', () => {
    const dir = path.join(ROOT, 'apps/company/src');
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f =>
      /\.(ts|tsx|json|md|txt)$/.test(f)
    );
    expect(files.length).toBeGreaterThan(0);
    for (const f of files)
      expect(readFileSync(path.join(dir, f), 'utf8'), f).not.toMatch(/(Ebda|ابدأ) (CRM|ERP)/);
  });
});
