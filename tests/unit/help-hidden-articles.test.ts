/**
 * `hidden: true` in a help article keeps it out of every published place: navigation, home, search index, sitemap,
 * llms.txt, help-manifest.json, the assistant corpus and registry, and its address is the normal 404 (no page is built).
 * Each test builds a small fixture twice: hidden (nothing may show) and not hidden (the same token must show, so the
 * test can fail). The last tests pin the real eta-e-receipts article.
 */
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build helper
import { isHiddenSource } from '../../apps/help/scripts/hidden.mjs';
// @ts-expect-error plain .mjs build helper
import { buildAssets } from '../../apps/api/scripts/build-help-corpus.mjs';

const REPO = join(__dirname, '..', '..');
const BUILD = join(REPO, 'apps/help/scripts/build.mjs');
const TOKEN = 'zzsecretarticle';
const made: string[] = [];

const article = (title: string, hidden: boolean, body: string) =>
  `---\ntitle: ${title}\ndescription: ${title} description\nsection: Settings\norder: 1\n${hidden ? 'hidden: true\n' : ''}---\n\n## Heading\n\n${body}\n`;

/** Fixture content folder with a normal article and a second article that is (or is not) hidden, in ar and en. */
function fixture(hidden: boolean): { content: string; out: string } {
  const root = mkdtempSync(join(tmpdir(), 'help-hidden-'));
  made.push(root);
  for (const lang of ['ar', 'en']) {
    mkdirSync(join(root, 'content', lang), { recursive: true });
    writeFileSync(
      join(root, 'content', lang, 'normal.mdx'),
      article('Normal article', false, 'plain words here')
    );
    writeFileSync(
      join(root, 'content', lang, `${TOKEN}.mdx`),
      article(`${TOKEN} title`, hidden, `${TOKEN} body`)
    );
  }
  return { content: join(root, 'content'), out: join(root, 'out') };
}

function build(f: { content: string; out: string }) {
  execFileSync('npx', ['tsx', BUILD], {
    cwd: join(REPO, 'apps/help'),
    env: { ...process.env, HELP_CONTENT_DIR: f.content, HELP_OUT_DIR: f.out },
    stdio: 'pipe',
  });
}

/** Every file under `dir` whose text contains the token (page, search index, sitemap, llms.txt, manifest ...). */
function filesWithToken(dir: string): string[] {
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(html|json|txt|xml|js)$/.test(n) && readFileSync(p, 'utf8').includes(TOKEN))
        hits.push(p.slice(dir.length));
    }
  };
  walk(dir);
  return hits.sort();
}

afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

describe('hidden help article: published output', () => {
  it('a hidden article appears in no file of the built site and its address has no page (404)', () => {
    const f = fixture(true);
    build(f);
    expect(filesWithToken(f.out)).toEqual([]);
    expect(existsSync(join(f.out, TOKEN, 'index.html'))).toBe(false);
    expect(existsSync(join(f.out, 'en', TOKEN, 'index.html'))).toBe(false);
    // the normal article is still built, so the empty result above is not an empty build
    expect(existsSync(join(f.out, 'normal', 'index.html'))).toBe(true);
    expect(existsSync(join(f.out, '404.html'))).toBe(true);
  }, 60_000);

  it('the same article not hidden shows in pages, search index, sitemap, llms.txt and manifest (mutation proof)', () => {
    const f = fixture(false);
    build(f);
    const hits = filesWithToken(f.out);
    expect(existsSync(join(f.out, TOKEN, 'index.html'))).toBe(true);
    for (const needle of [
      'normal/index.html',
      'search-index.en.json',
      'search-index.ar.json',
      'sitemap.xml',
      'llms.txt',
      'help-manifest.json',
    ]) {
      expect(
        hits.some(h => h.endsWith(needle)),
        `${needle} should list the visible article`
      ).toBe(true);
    }
  }, 60_000);

  it('a hidden article in one language only fails the build', () => {
    const f = fixture(true);
    writeFileSync(
      join(f.content, 'en', `${TOKEN}.mdx`),
      article(`${TOKEN} title`, false, `${TOKEN} body`)
    );
    expect(() => build(f)).toThrow();
  }, 60_000);
});

describe('hidden help article: assistant corpus and registry', () => {
  it('the corpus has no hidden article; the same article not hidden is in it (mutation proof)', async () => {
    const hiddenFx = fixture(true);
    const shownFx = fixture(false);
    const a = await buildAssets(hiddenFx.content);
    const b = await buildAssets(shownFx.content);
    expect(a.corpus).not.toContain(TOKEN);
    expect(b.corpus).toContain(TOKEN);
  }, 60_000);

  it('the real eta-e-receipts article is hidden in ar and en, in no corpus doc, and no registry entry points at it', async () => {
    for (const lang of ['ar', 'en'])
      expect(
        isHiddenSource(
          readFileSync(join(REPO, 'apps/help/content', lang, 'eta-e-receipts.mdx'), 'utf8')
        )
      ).toBe(true);
    const { corpus, registry } = await buildAssets();
    expect(corpus).not.toContain('"articleId":"eta-e-receipts"');
    expect(registry).not.toContain('"helpArticle":"eta-e-receipts"');
  }, 60_000);

  it('isHiddenSource reads only the front matter', () => {
    expect(isHiddenSource('---\ntitle: a\nhidden: true\n---\nbody')).toBe(true);
    expect(isHiddenSource('---\ntitle: a\nhidden: false\n---\nbody')).toBe(false);
    expect(isHiddenSource('---\ntitle: a\n---\nhidden: true')).toBe(false);
    expect(isHiddenSource('hidden: true')).toBe(false);
  });
});
