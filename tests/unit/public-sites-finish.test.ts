/**
 * Finishing touches of the public sites that a later change could quietly undo: the help home folded by topic with Arabic topic
 * names, list items that are only a link drawn as 44px rows, and long names that break instead of widening a phone page.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRAND, SITE_FOOTER_CSS } from '@ebda/shared/brand';
// @ts-expect-error plain .mjs build helper
import { renderMdx } from '../../packages/site-kit/src/build/mdx.mjs';

const REPO = join(__dirname, '..', '..');
const css = (p: string) => readFileSync(join(REPO, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** The declarations of every rule whose selector list contains `selector`. */
const rule = (sheet: string, selector: string) =>
  [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(m =>
      m[1]!
        .split(',')
        .map(s => s.trim())
        .includes(selector)
    )
    .map(m => m[2])
    .join(';');

describe('help home', () => {
  let out = '';
  beforeAll(() => {
    out = mkdtempSync(join(tmpdir(), 'help-home-'));
    execFileSync('npx', ['tsx', join(REPO, 'apps/help/scripts/build.mjs')], {
      cwd: join(REPO, 'apps/help'),
      env: { ...process.env, HELP_OUT_DIR: out },
      stdio: 'pipe',
    });
  }, 120_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  for (const [lang, file] of [
    ['ar', 'index.html'],
    ['en', 'en/index.html'],
  ] as const) {
    it(`${lang}: five open articles per product, the rest folded, none lost`, () => {
      const html = readFileSync(join(out, file), 'utf8');
      const main = html.slice(html.indexOf('<section class="group"'), html.indexOf('<footer'));
      const count = (s: string) => s.match(/<li><a href="/g)?.length ?? 0;
      const open = main.replace(/<details class="fold">[\s\S]*?<\/details>/g, '');
      expect(count(open)).toBe(10);
      const manifest = readFileSync(join(out, 'sitemap.xml'), 'utf8');
      const articles = (manifest.match(/<loc>/g)!.length - 2) / 2;
      expect(count(main)).toBe(articles);
    });
  }

  it('"Open the dashboard" never leads to a placeholder address, and a Chat guide opens the Chat app', () => {
    const pages = readdirSync(out, { recursive: true, encoding: 'utf8' }).filter(f =>
      f.endsWith('index.html')
    );
    const links = pages.flatMap(f =>
      [...readFileSync(join(out, f), 'utf8').matchAll(/class="btn btn-ghost" href="([^"]+)"/g)].map(
        m => ({ chat: f.includes('whatsapp/'), href: m[1]! })
      )
    );
    expect(links.length).toBeGreaterThan(100);
    expect(links.filter(l => /[[\]]|\/:/.test(l.href))).toEqual([]);
    const chat = links.filter(l => l.chat);
    expect(chat.length).toBeGreaterThan(0);
    for (const l of chat) expect(l.href.startsWith(`https://${BRAND.hosts.chat}/`)).toBe(true);
  });

  it('an Arabic topic name is never English, on the home and in the side menu', () => {
    for (const file of ['index.html', 'shipping/index.html']) {
      const names = [...readFileSync(join(out, file), 'utf8').matchAll(/<summary>([^<]+)/g)].map(
        m => m[1]!.trim()
      );
      expect(names.length).toBeGreaterThan(5);
      for (const n of names) expect(n).not.toMatch(/[A-Za-z]/);
    }
  });
});

describe('targets and long names', () => {
  it('a list item that is only a link is a row; a link in a sentence stays text', async () => {
    const { html } = await renderMdx('- [Only](/a/)\n- Read [this](/b/) first\n');
    expect(html).toContain('<li class="link-row"><a href="/a/">');
    expect(html).toContain('<li>Read <a href="/b/">');
    for (const s of ['.link-row > a', '.nf .nf-map a'])
      expect(rule(css('packages/site-kit/src/css/site.css'), s)).toContain('min-height: 44px');
  });
  it('code and API addresses break on a phone', () => {
    const site = css('packages/site-kit/src/css/site.css');
    expect(rule(site, 'code')).toContain('overflow-wrap: break-word');
    expect(rule(site, '.op h3 > span:not(.method)')).toContain('overflow-wrap: anywhere');
  });
  it('links that stand alone on ebda.app pages are 44px high, and the legal contents end above the cookie bar', () => {
    const g = css('apps/marketing/src/app/globals.css');
    // the contents list's own styles load with the legal pages only (legal-toc.css)
    const toc = css('apps/marketing/src/app/legal-toc.css');
    expect(rule(toc, '.legal-toc a')).toContain('min-height: 44px');
    for (const s of ['.legal-back a', '#s-more li a', '.office a', '.credit-list a'])
      expect([s, rule(g, s).includes('min-height: 44px')]).toEqual([s, true]);
    expect(rule(g, '.legal-toc')).toContain('--ebda-consent-h');
  });
  it('the consent box of both contact forms has a 44px area that belongs to its label', () => {
    for (const p of ['apps/marketing/src/app/contact.css', 'apps/company/src/site.css']) {
      const area = rule(css(p), '.cf-consent label::before');
      expect(area).toContain('width: 44px');
      expect(area).toContain('height: 44px');
    }
  });
  it('a short footer link is at least 44px wide', () => {
    expect(rule(SITE_FOOTER_CSS, '.sf-col a')).toContain('min-width:44px');
  });
});
