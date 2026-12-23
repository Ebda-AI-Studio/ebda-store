/** Row 3500: the four columns of the points history fit a 390 px phone: tighter cells and a date that may wrap. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('points history on a phone', () => {
  it('tightens the cells and lets the date wrap below the sm width', () => {
    const src = readFileSync('apps/web/src/app/account/loyalty/LoyaltyClient.tsx', 'utf8');
    const table = src.match(/<table className="([^"]+)"/)?.[1] ?? '';
    for (const rule of ['[&_td]:px-2', '[&_th]:px-2', '[&_td:first-child]:whitespace-normal'])
      expect(table).toContain(`max-sm:${rule}`);
  });
});
