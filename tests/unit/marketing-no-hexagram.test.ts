import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Ruling MKT-NO-HEXAGRAM-1 (Ahmad 2026-11-03) is now moot: BRAND-TECH-1 (2026-11-30) removed every geometric motif from the marketing site, and
 * CONTENT-ONE-SOURCE-1 (2026-12-01) removed the support-site art generators (help, docs, status). Nothing draws a star, so no star can be a hexagram.
 * What remains is the no-ornament guard: marketing here, help/docs/status/company in `support-sites-no-ornament.test.ts`.
 */
const ROOT = path.resolve(__dirname, '../..');
const MARKETING = path.join(ROOT, 'apps/marketing');

/** BRAND-TECH-1 (Ahmad 2026-11-30): the marketing site carries NO geometric ornament at all, so nothing of the old motif system may return. */
describe('BRAND-TECH-1: the marketing site has no Islamic-geometry ornament', () => {
  it('the motif files, canvas script, poster and stylesheet are gone', () => {
    for (const rel of [
      'public/motifs',
      'public/studio-pattern.js',
      'src/components/GirihPoster.tsx',
      'src/app/motifs.css',
    ])
      expect(existsSync(path.join(MARKETING, rel)), rel).toBe(false);
  });
  it('no marketing source or stylesheet references a motif, girih lattice, medallion or arch frame', () => {
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap(e =>
        e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]
      );
    const bad = /girih|motifs\/|studio-pattern|medallion|arch-poly|mashrab/i;
    for (const f of walk(path.join(MARKETING, 'src')).filter(x => /\.(tsx?|css)$/.test(x)))
      expect(readFileSync(f, 'utf8'), path.relative(ROOT, f)).not.toMatch(bad);
  });
});
