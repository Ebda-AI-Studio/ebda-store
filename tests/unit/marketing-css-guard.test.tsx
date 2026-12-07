/**
 * Guard: classes that /store and /features render must keep a CSS rule (#1160 dropped the `.rails` rules by hand
 * in a rebase and the live provider lists shipped as bulleted logo stacks; the strip is now removed). Renders the
 * real pages to static HTML and checks the 3D viewer section and the "and more" list exist, each with a selector.
 */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Home } from '../../apps/marketing/src/components/Home';
import { FeaturesPage } from '../../apps/marketing/src/components/FeaturesPage';

const dir = path.resolve(__dirname, '../../apps/marketing/src/app');
// the stylesheets the home (the Store page) and /features load: global, the site chrome (header/footer nav), the 3D viewer, the home's own night hero and AI consoles
const foundation = path.resolve(__dirname, '../../packages/shared/src/foundation');
// plus the foundation tech language the home loads (tech.css, vendored)
const css = [
  path.join(dir, 'globals.css'),
  path.join(dir, 'chrome.css'),
  path.join(dir, 'm3d.css'),
  path.join(dir, 'home-tech.css'),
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
      // the home shows 3D as one compact item that links to the live viewer on /features (the tidy pass); the viewer itself is styled there
      expect(html).toContain('id="model3d"');
      expect(html).toContain('model3d-compact');
      expect(html).toMatch(/\/features\/?#model3d/);
      expect(html).not.toContain('m3d-wrap');
      expect(hasRule('model3d-compact')).toBe(true);
      const features = renderToStaticMarkup(<FeaturesPage locale={locale} />);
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
