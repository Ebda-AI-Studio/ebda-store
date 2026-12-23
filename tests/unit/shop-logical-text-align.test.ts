/**
 * The shop is Arabic first. `text-left` / `text-right` name a physical side, so
 * a column title stays on the left while the Arabic text under it sits on the
 * right. `text-start` / `text-end` follow the page direction.
 */
// @repo-wide-guard
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it, expect } from 'vitest';

const SRC = join(__dirname, '../../apps/web/src');
const PHYSICAL = /(?<![\w:-])text-(left|right)(?![\w-])/g;

/** Files still waiting, with their count. Only lower these; never add one. */
const PENDING: Record<string, number> = {
  'app/account/orders/[id]/OrderDetailClient.tsx': 5,
  'app/auth/login/LoginClient.tsx': 1,
  'app/products/[slug]/ProductDetailClient.tsx': 1,
  'components/BundleLine.tsx': 1,
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.tsx') && !entry.name.includes('.test.') ? [path] : [];
  });
}

describe('shop text alignment follows the page direction', () => {
  it('uses no physical side outside the pending files', () => {
    const found: Record<string, number> = {};
    for (const path of sources(SRC)) {
      const count = readFileSync(path, 'utf8').match(PHYSICAL)?.length ?? 0;
      const name = relative(SRC, path);
      if (count > (PENDING[name] ?? 0)) found[name] = count;
    }
    expect(found).toEqual({});
  });
});
