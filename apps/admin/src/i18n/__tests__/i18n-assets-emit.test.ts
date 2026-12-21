import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs build script, no types
import { emitI18nAssets, LOCALES } from '../../../scripts/emit-i18n-assets.mjs';

const SRC = path.join(__dirname, '../messages');
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Every key path with its leaf value, so a missing, extra or changed text is named. */
function leaves(v: unknown, at = ''): Array<[string, unknown]> {
  if (v !== null && typeof v === 'object')
    return Object.entries(v).flatMap(([k, x]) => leaves(x, at ? `${at}.${k}` : k));
  return [[at, v]];
}

describe('the emitted text catalogues (public/i18n)', () => {
  it('are byte-for-byte the catalogues, with every key and value equal', () => {
    const out = mkdtempSync(path.join(tmpdir(), 'i18n-emit-'));
    made.push(out);
    emitI18nAssets(SRC, out);
    expect(LOCALES).toEqual(['ar', 'en']);
    for (const l of LOCALES as string[]) {
      const source = readFileSync(path.join(SRC, `${l}.json`));
      const copy = readFileSync(path.join(out, `${l}.json`));
      expect(copy.equals(source), `${l}: bytes`).toBe(true);
      expect(leaves(JSON.parse(copy.toString('utf8'))), `${l}: keys and values`).toEqual(
        leaves(JSON.parse(source.toString('utf8')))
      );
    }
  });
});
