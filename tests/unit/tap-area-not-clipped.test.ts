import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Row 4058: a tap area drawn with a ::before / ::after box outside the element is cut off when the same element hides its
 * overflow (line-clamp, truncate, overflow-hidden). The clamp belongs on a child.
 */
const SRC = fileURLToPath(new URL('../../apps/web/src', import.meta.url));
const clipped =
  /(?=.*\b(?:before|after):-inset)(?=.*(?<![\w:-])(?:line-clamp-\d|truncate|overflow-hidden)\b)/;

describe('a stretched tap area is not clipped by its own element', () => {
  it('no storefront class list has both', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(f =>
      f.endsWith('.tsx')
    );
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap(f =>
      readFileSync(path.join(SRC, f), 'utf8')
        .split('\n')
        .flatMap((line, i) => (clipped.test(line) ? [`${f}:${i + 1}`] : []))
    );
    expect(found).toEqual([]);
  });
});
