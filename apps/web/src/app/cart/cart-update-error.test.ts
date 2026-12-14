import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cartUpdateErrorKind } from './cart-update-error';

describe('cart quantity refusal: say the true reason (B1)', () => {
  it('only the stock refusal says "no more of this item"', () => {
    expect(cartUpdateErrorKind('INSUFFICIENT_INVENTORY')).toBe('stock');
  });
  it('the API 500 (INTERNAL_ERROR) and the client faults are NOT a stock message', () => {
    for (const code of [
      'INTERNAL_ERROR',
      'TIMEOUT',
      'INVALID_RESPONSE',
      'UNKNOWN',
      'NETWORK_ERROR',
      'SERVER_ERROR',
      undefined,
    ]) {
      expect(cartUpdateErrorKind(code)).toBe('general');
    }
  });
  it('a line removed elsewhere is its own message', () => {
    expect(cartUpdateErrorKind('NOT_FOUND')).toBe('gone');
  });
  it('a throttle stays a throttle', () => {
    expect(cartUpdateErrorKind('RATE_LIMITED')).toBe('throttled');
  });
  it('the cart page uses it, with no hand-made list of codes left beside it', () => {
    const src = readFileSync(join(__dirname, 'CartClient.tsx'), 'utf8');
    expect(src).toContain('cartUpdateErrorKind(');
    expect(src).not.toMatch(/e\.code !== 'SERVER_ERROR'/);
  });
});
