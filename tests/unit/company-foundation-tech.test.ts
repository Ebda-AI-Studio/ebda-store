import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The company home takes its very large hero, section headings, night and tint bands and ruled lists from ebda-foundation tech.css (vendored under
// packages/shared/src/foundation). A local copy of one of those pieces must not come back: it would fork the look from the foundation.
const root = path.resolve(__dirname, '../..');
const read = (f: string) => readFileSync(path.join(root, f), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const local =
  strip(read('apps/company/src/home.css')) +
  '\n' +
  strip(read('apps/company/src/home-products.css'));
const render = read('apps/company/src/render.ts');

describe('company home: foundation tech pieces are not copied locally', () => {
  it('build copies tech.css and the home and service pages load it after home.css', () => {
    expect(read('apps/company/scripts/build.ts')).toContain(
      "'packages/shared/src/foundation/tech.css'".replace('packages', '../../packages')
    );
    expect(render.match(/css: \['\/home\.css', '\/tech\.css'\]/g)).toHaveLength(2);
  });
  it('home css defines none of the foundation pieces', () => {
    const copies = [
      /\.hero-type(?![\w-])/, // the type-only hero is .ebda-hero-type
      /\.offer (ul|li)(?![\w-])/,
      /\.offer h3(?![\w-\s]*a\b)/, // `.offer h3 a` (the link) stays local
      /\.offer-ex(?![\w-])/,
      /\.chat-does(?![\w-])/,
      /\.steps-home (ol|li|h3)(?![\w-])/,
      /\.products\s*\{[^}]*background/, // the night ground is .ebda-tech
      /\.contact-home\s*\{[^}]*(background|padding-block)/, // the tint ground is .ebda-band-tint, the padding .ebda-sec-large
      /\.(products|steps-home|contact-home) h2/, // the large heading is .ebda-sec-large h2
    ];
    for (const re of copies) expect(local, String(re)).not.toMatch(re);
  });
  it('the markup uses the foundation class names', () => {
    for (const c of [
      'ebda-hero-type',
      'ebda-sec-large',
      'ebda-tech',
      'ebda-band-tint',
      'ebda-rules',
      'ebda-rules-ex',
    ])
      expect(render, c).toContain(c);
    expect(render).not.toMatch(/class="(chat-does|offer-ex)"|[ '"]hero-type[ '"]/);
  });
});
