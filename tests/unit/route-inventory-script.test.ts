/** Ruling GEN-OUT-2: docs/api/route-inventory.md is a git-ignored on-demand output; what is gated is that the generator RUNS. */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');

describe('scripts/api-route-inventory.mjs', () => {
  it('runs (exit 0) and writes a non-empty inventory', () => {
    const out = execFileSync(process.execPath, ['scripts/api-route-inventory.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(out).toMatch(/wrote docs\/api\/route-inventory\.md: [1-9]\d* routes/);
    const doc = readFileSync(path.join(ROOT, 'docs/api/route-inventory.md'), 'utf8');
    expect(doc.length).toBeGreaterThan(1000);
    expect(doc).toContain('# API route inventory');
  }, 60_000);
});
