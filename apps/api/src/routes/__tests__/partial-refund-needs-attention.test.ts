import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { partialRefundBody } from '../../lib/partial-refund-response';

// A refund committed but its after-effects (books) failed: the route must say so, not answer a clean success.
describe('POST /orders/:id/partial-refund response', () => {
  const ret = { id: 'r1', returnNumber: 'RET-1', refundAmount: 12000 };
  it('a clean refund has no needsAttention key', () => {
    expect(partialRefundBody(ret, false)).toEqual({
      returnId: 'r1',
      returnNumber: 'RET-1',
      refundAmount: 12000,
      walletAmount: 0,
      replayed: false,
    });
  });
  it('surfaces needsAttention and its reason, also on a replay', () => {
    const flagged = { ...ret, needsAttention: true, attentionReason: 'post_refund_effects_failed' };
    for (const replayed of [false, true])
      expect(partialRefundBody(flagged, replayed)).toMatchObject({
        refundAmount: 12000,
        replayed,
        needsAttention: true,
        attentionReason: 'post_refund_effects_failed',
      });
  });
  it('the route builds its body through the helper (the flag cannot be dropped again)', () => {
    const src = readFileSync(join(__dirname, '..', 'order.routes.ts'), 'utf8');
    const at = src.indexOf("'/:orderId/partial-refund'");
    expect(at).toBeGreaterThan(0);
    expect(src.slice(at, at + 3500)).toContain('partialRefundBody(ret, out.replayed)');
  });
});
