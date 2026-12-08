/**
 * Every link of ours to WhatsApp on the public sites carries a ready message, so the chat says which site and page it came from.
 * ebda.app (with the Chat page) and status are rendered from their footers and held by the source rule at the end; the company site,
 * help and docs are read as whole built pages.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { whatsappDisplay } from '@ebda/shared/brand';
import { Footer } from '../../apps/marketing/src/components/Footer';
import { SITE_PAGES, absoluteUrl, pagePath } from '../../apps/marketing/src/lib/site';
import { allPages, notFound } from '../../apps/company/src/render';

const REPO = join(__dirname, '..', '..');
const waLinks = (html: string) =>
  [...html.matchAll(/href="(https:\/\/(?:wa\.me|api\.whatsapp\.com)[^"]*)"/g)].map(m => m[1]!);
const text = (href: string) =>
  new URL(href.replaceAll('&amp;', '&')).searchParams.get('text') ?? '';
const address = (url: string) => url.replace('https://', '').replace(/\/$/, '');

describe('ebda.app', () => {
  for (const lang of ['ar', 'en'] as const)
    it(`${lang}: the footer number of every page names that page and stays a number`, () => {
      for (const page of SITE_PAGES) {
        const html = renderToStaticMarkup(<Footer locale={lang} page={page} />);
        const links = waLinks(html);
        expect(links).toHaveLength(1);
        expect(text(links[0]!)).toContain(address(absoluteUrl(pagePath(lang, page))));
        expect(html).toContain(`>${whatsappDisplay()}<`);
      }
    });
});

describe('company site', () => {
  it('every WhatsApp link of every page and of both 404 pages has a message', () => {
    const pages = [...allPages().map(p => p.html), notFound('ar'), notFound('en')];
    for (const html of pages) {
      const links = waLinks(html);
      expect(links.length).toBeGreaterThan(0);
      for (const l of links) expect(text(l)).not.toBe('');
    }
    const home = allPages().find(p => p.path === '/')!;
    for (const l of waLinks(home.html)) expect(text(l)).toContain('ebdaaistudio.com');
  });
});

describe('help and docs', () => {
  let tmp = '';
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'wa-links-'));
    mkdirSync(join(tmp, 'gen'));
    writeFileSync(join(tmp, 'gen/openapi.json'), JSON.stringify({ openapi: '3.0.0', paths: {} }));
    writeFileSync(join(tmp, 'gen/coverage.json'), JSON.stringify({ operations: 0, handlers: 0 }));
    for (const app of ['help', 'docs'])
      execFileSync('npx', ['tsx', join(REPO, 'apps', app, 'scripts/build.mjs')], {
        cwd: join(REPO, 'apps', app),
        env: {
          ...process.env,
          HELP_OUT_DIR: join(tmp, 'help'),
          DOCS_OUT_DIR: join(tmp, 'docs'),
          DOCS_GENERATED_DIR: join(tmp, 'gen'),
        },
        stdio: 'pipe',
      });
  }, 180_000);
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  for (const app of ['help', 'docs'])
    it(`${app}: every WhatsApp link of every page has a message that names the site or the guide`, () => {
      const dir = join(tmp, app);
      const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f =>
        f.endsWith('.html')
      );
      expect(files.length).toBeGreaterThan(20);
      for (const f of files) {
        const links = waLinks(readFileSync(join(dir, f), 'utf8'));
        expect([f, links.length > 0]).toEqual([f, true]);
        expect([f, links.filter(l => !text(l))]).toEqual([f, []]);
        expect([f, links.some(l => text(l).includes(`${app}.ebda.app`))]).toEqual([f, true]);
      }
    });
});

describe('source rule, all six sites', () => {
  it('nobody asks for our WhatsApp address without a text', () => {
    const roots = [
      'apps/marketing/src',
      'apps/company/src',
      'apps/status/src',
      'apps/help/scripts',
      'apps/docs/scripts',
      'packages/site-kit/src',
      'packages/shared/src/brand',
    ];
    const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    // `whatsappUrl()` with no text, or a hard-coded wa.me / api.whatsapp.com address that ends after the number (no `?text=`)
    const bareCall =
      /whatsappUrl\(\s*\)|(?:wa\.me\/|api\.whatsapp\.com\/send\/?\?phone=)\+?\d+(?![\d?&])/;
    const files = [
      ...roots.flatMap(root =>
        readdirSync(join(REPO, root), { recursive: true, encoding: 'utf8' })
          .filter(f => /\.(ts|tsx|mjs)$/.test(f))
          .map(f => `${root}/${f}`)
      ),
      // the assistant's help corpus is built from the help site's guides; it names our number too
      'apps/api/scripts/build-help-corpus.mjs',
    ];
    const bare = files.filter(f => bareCall.test(code(readFileSync(join(REPO, f), 'utf8'))));
    expect(bare).toEqual([]);
  });
  it('the status page gives its own address to the footer', () => {
    const src = readFileSync(join(REPO, 'apps/status/src/render.ts'), 'utf8');
    expect(src).toContain('`${origin}${home}`)}');
  });
});
