import { describe, expect, it } from 'vitest';
import { formatSpend } from './ai-spend';

describe('formatSpend names the currency (AI-SPEND-EGP-1221)', () => {
  it('writes EGP after every figure', () => {
    expect(formatSpend(1_234_500)).toBe('1.2345\u00A0EGP');
    expect(formatSpend(0)).toBe('0\u00A0EGP');
    expect(formatSpend(10)).toBe('<0.0001\u00A0EGP');
  });
});
