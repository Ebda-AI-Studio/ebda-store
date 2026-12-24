/** Row 3626 item 7: a long "Show me where" or source chip wraps inside the assistant panel instead of being cut off. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = readFileSync('apps/admin/src/components/assistant/Citation.tsx', 'utf8');

describe('assistant chips', () => {
  it('both chip links may wrap and grow, never under 44 px', () => {
    const rule = src.match(/const CHIP =\s*'([^']+)'/)?.[1] ?? '';
    for (const c of [
      'whitespace-normal',
      'h-auto',
      'min-h-11',
      'max-w-[calc(100%-0.25rem)]',
      'shrink',
    ])
      expect(rule.split(' '), c).toContain(c);
    expect(src.match(/className: CHIP,/g)).toHaveLength(2);
  });
});
