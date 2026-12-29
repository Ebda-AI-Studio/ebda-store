import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error - the additions file is plain ESM JavaScript, not a typed module
import { STORE_LATE_COLUMN_MIGRATIONS } from '../scripts/cf-additions.mjs';

/**
 * A store-late-column migration is emitted by scripts/generate.mjs only when that file names it:
 * the emitter takes one positional SQL argument per migration, and the list of files it writes is
 * built from those arguments. #1914 added migrations/store/0026_promotion_redemption_caps.sql and
 * hand-wrote its entry in migrations.generated.ts, but the generator was never given the 0026
 * argument, so `generate.mjs --check` wanted to delete the entry again and cf-schema-current went
 * red on main. This pins the wiring for every late-column migration, not just 0026.
 */
const pkg = path.join(__dirname, '..');
const generator = readFileSync(path.join(pkg, 'scripts', 'generate.mjs'), 'utf8');

describe('every store late-column migration is wired into generate.mjs', () => {
  const entries = Object.entries(STORE_LATE_COLUMN_MIGRATIONS as Record<string, string>);

  it('finds the late-column migrations', () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  for (const [n, name] of entries) {
    const file = `${String(n).padStart(4, '0')}_${name}.sql`;
    it(`${file} is named by the generator`, () => {
      expect(generator).toContain(file);
    });
  }
});
