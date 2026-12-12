import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The ebda.app home takes its night hero, notifications, strip of logos and admin screen from ebda-foundation tech.css (vendored under
// packages/shared/src/foundation). A local copy of one of those pieces must not come back: it would fork the look from the foundation.
const root = path.resolve(__dirname, '../..');
const read = (f: string) => readFileSync(path.join(root, f), 'utf8');
const local = read('apps/marketing/src/app/home-tech.css').replace(/\/\*[\s\S]*?\*\//g, '');

describe('marketing home: foundation tech pieces are not copied locally', () => {
  it('loads tokens.css and tech.css before its own home-tech.css', () => {
    const home = read('apps/marketing/src/components/Home.tsx');
    const tokens = home.indexOf('foundation/tokens.css');
    const tech = home.indexOf('foundation/tech.css');
    const own = home.indexOf('@/app/home-tech.css');
    expect(tokens).toBeGreaterThan(-1);
    expect(tech).toBeGreaterThan(tokens);
    expect(own).toBeGreaterThan(tech);
  });
  it('home-tech.css defines none of the foundation pieces', () => {
    const copies = [
      /\.hero-night(?![\w-])/, // the hero shell is .ebda-hero-night
      /\.hero-visual(?![\w-])/,
      /\.hero-events(?![\w-])/,
      /\.hero-strip(?![\w-])/,
      /\.strip-chip(?![\w-])/,
      /(^|[\s,}])\.adm(?![\w-])/,
      /\.adm-(card|title|bar|hint|btn|group|label|side|field|tag|value|meta|count|chip)(?![\w-])/,
      /@keyframes\s+ev-in/,
      /radial-gradient\(/, // the one brass light lives in tech.css
      /--pw\s*:/,
    ];
    for (const re of copies) expect(local, String(re)).not.toMatch(re);
  });
  it('the markup uses the foundation class names', () => {
    const tsx =
      read('apps/marketing/src/components/Home.tsx') +
      read('apps/marketing/src/components/AiProductScreen.tsx');
    for (const c of [
      'ebda-hero-night',
      'ebda-hero-visual',
      'ebda-events',
      'ebda-strip',
      'ebda-strip-row',
      'ebda-strip-logos',
      'ebda-strip-chip',
      'ebda-screen-card',
    ])
      expect(tsx, c).toContain(c);
    expect(tsx).not.toMatch(/className="(hero-events|hero-strip|strip-chip|adm-card)"/);
  });
});
