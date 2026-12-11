/**
 * Guard: classes that /store and /features render must keep a CSS rule (#1160 dropped the `.rails` rules by hand
 * in a rebase and the live provider lists shipped as bulleted logo stacks; the strip is now removed). Renders the
 * real pages to static HTML and checks the 3D viewer section and the "and more" list exist, each with a selector.
 */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Home } from '../../apps/marketing/src/components/Home';
import { FeaturesPage } from '../../apps/marketing/src/components/FeaturesPage';

const dir = path.resolve(__dirname, '../../apps/marketing/src/app');
// the stylesheets the home (the Store page) and /features load: global, the site chrome (header/footer nav), the 3D viewer, the home's own night hero and AI consoles
const foundation = path.resolve(__dirname, '../../packages/shared/src/foundation');
// plus the foundation tech language the home loads (tech.css, vendored)
// plus every stylesheet imported by the two pages or by a component they render directly (story.css comes with StoryPlay, m3d.css with Product3D)
const comp = path.resolve(__dirname, '../../apps/marketing/src/components');
const pageSources = ['RootShell.tsx', 'Home.tsx', 'FeaturesPage.tsx'].flatMap(p => {
  const src = readFileSync(path.join(comp, p), 'utf8');
  const local = [...src.matchAll(/from '\.\/([A-Za-z0-9]+)'/g)].map(m => `${m[1]}.tsx`);
  return [
    src,
    ...local
      .filter(f => existsSync(path.join(comp, f)))
      .map(f => readFileSync(path.join(comp, f), 'utf8')),
  ];
});
const imported = new Set(
  pageSources.flatMap(s => [...s.matchAll(/import '@\/app\/([\w-]+\.css)'/g)].map(m => m[1]!))
);
const css = [
  path.join(dir, 'globals.css'),
  ...[...imported].map(f => path.join(dir, f)),
  path.join(foundation, 'tech.css'),
]
  .map(f => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))
  .join('\n');
const hasRule = (cls: string) => new RegExp(`\\.${cls}(?![\\w-])`).test(css);

describe('marketing: rendered classes keep their CSS', () => {
  for (const locale of ['ar', 'en'] as const) {
    it(`/store ${locale}: 3D viewer section exists and is styled; no provider rail`, () => {
      const html = renderToStaticMarkup(<Home locale={locale} />);
      expect(html).not.toContain('class="rails"'); // the old `.rails` provider rail stays gone; the payment and shipping strap is `.ebda-strip` (MKT-PROVIDER-STRIP-2, Ahmad 2026-12-07)
      // 3D lives on /features only (book audit 2026-12-08, row 13: a shorter home)
      expect(html).not.toContain('id="model3d"');
      expect(html).not.toContain('m3d-wrap');
      const features = renderToStaticMarkup(<FeaturesPage locale={locale} />);
      expect(features).toContain('id="model3d"');
      expect(features).toContain('m3d-wrap');
      for (const c of ['m3d-wrap']) expect(hasRule(c), `.${c}`).toBe(true);
    });
    it(`/features ${locale}: the "and more" list exists and is styled`, () => {
      const html = renderToStaticMarkup(<FeaturesPage locale={locale} />);
      expect(html).toContain('class="more-list"');
      expect(hasRule('more-list')).toBe(true);
    });
  }
  it('every classed <ul>/<ol> on /store and /features has a CSS rule (bare lists are styled by their parent)', () => {
    for (const locale of ['ar', 'en'] as const) {
      const html =
        renderToStaticMarkup(<Home locale={locale} />) +
        renderToStaticMarkup(<FeaturesPage locale={locale} />);
      const lists = [...html.matchAll(/<(ul|ol)\s[^>]*?class="([^"]*)"/g)];
      // must actually see classed lists, or this check passes vacuously (it did: the first regex had no space)
      expect(lists.length, `classed lists found (${locale})`).toBeGreaterThan(0);
      const bare = lists.filter(m => !m[2].split(' ').some(hasRule)).map(m => m[0]);
      expect(bare, `unstyled lists (${locale})`).toEqual([]);
    }
  });
});
