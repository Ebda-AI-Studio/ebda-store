/** A link to the help centre must name a page that exists: Arabic lives at the root, English under /en/. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const apps = path.resolve(__dirname, '../../apps');
const pages = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? pages(p) : /\.mdx?$/.test(e.name) ? [p] : [];
  });

const exists = (url: string): boolean => {
  const parts = url.split(/[?#]/)[0]!.split('/').filter(Boolean);
  const locale = parts[0] === 'en' ? 'en' : 'ar';
  const slug = (parts[0] === 'en' ? parts.slice(1) : parts).join('/');
  if (!slug) return true; // the home page of each language is generated, not an article
  const base = path.join(apps, 'help/content', locale, slug);
  return ['.mdx', '.md', '/index.mdx', '/index.md'].some(ext => existsSync(base + ext));
};

it('every help-centre link in the help and developer articles resolves to a page', () => {
  const bad: string[] = [];
  let seen = 0;
  for (const app of ['help', 'docs']) {
    for (const file of pages(path.join(apps, app, 'content'))) {
      const text = readFileSync(file, 'utf8');
      const links = [...text.matchAll(/https:\/\/help\.ebda\.app(\/[^\s)"'<>`]*)/g)].map(
        m => m[1]!
      );
      // a relative link inside the help centre points at the help centre; images and files are not pages
      if (app === 'help')
        links.push(...[...text.matchAll(/(?<!!)\]\((\/[^)\s]*)\)/g)].map(m => m[1]!));
      for (const link of links) {
        if (link.includes('{{') || /\.[a-z0-9]+$/i.test(link)) continue;
        seen++;
        if (!exists(link)) bad.push(`${path.relative(apps, file)} -> ${link}`);
      }
    }
  }
  expect(seen).toBeGreaterThan(100);
  expect(bad).toEqual([]);
});
