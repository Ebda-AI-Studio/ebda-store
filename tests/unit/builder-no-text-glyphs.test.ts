/**
 * Guard G7 for the editor (B5): no text glyph stands in for an icon anywhere in
 * `apps/admin/src/app/stores/[id]/builder/**` (arrows, eyes, crosses, grips, triangles, undo/redo
 * arrows, ticks). Icons come from lucide-react with an aria-label; a glyph is read aloud as its
 * Unicode name, does not mirror in RTL and sits on the text baseline.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '../../apps/admin/src/app/stores/[id]/builder');
const GLYPHS = /[↑↓←→↔↕↶↷↺↻◉◌●○✕✖✓✔⋮⋯⋮▼▲◀▶►▸▾⧉⌃⌄]/u;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
  });
}

describe('no text glyph in the builder (G7)', () => {
  it('scans the builder folder', () => {
    expect(walk(ROOT).length).toBeGreaterThan(10);
  });

  it('finds none in builder/**', () => {
    const hits: string[] = [];
    for (const f of walk(ROOT)) {
      readFileSync(f, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (GLYPHS.test(line)) hits.push(`${relative(ROOT, f)}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(hits).toEqual([]);
  });

  it('the guard itself catches a glyph', () => {
    expect(GLYPHS.test('<button>✕</button>')).toBe(true);
    expect(GLYPHS.test('<X className="h-4 w-4" />')).toBe(false);
  });
});
