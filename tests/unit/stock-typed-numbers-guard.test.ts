/**
 * Guard: a stock screen never reads a typed number as `parseInt(e.target.value) || n` (or Math.max around it). That rewrites
 * the field while it is being typed: a lone "-" became 0 (so "-5" added stock) and an emptied quantity snapped back to 1.
 * Keep the text as typed and read it with `readWhole` from @ebda/shared.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../../apps/admin/src/app/stores/[id]/stock');
// A sort priority, never a quantity: emptied means 0.
const ALLOWED = ['priority: parseInt(e.target.value) || 0'];

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []
  );

describe('stock number fields keep what was typed', () => {
  it('no screen under /stock rewrites the field through parseInt', () => {
    const bad = files(ROOT).flatMap(path =>
      readFileSync(path, 'utf8')
        .split('\n')
        .filter(line => /(parseInt|parseFloat|Number)\(e\.target\.value[^)]*\)\s*\|\|/.test(line))
        .filter(line => !ALLOWED.some(a => line.includes(a)))
        .map(line => `${path}: ${line.trim()}`)
    );
    expect(bad).toEqual([]);
  });
});
