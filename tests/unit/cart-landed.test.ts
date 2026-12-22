/**
 * A checkout link reads the names of the skipped products AFTER the other lines are already in the cart, so a failed read must not
 * turn into "we could not add the products".
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ storeDb: vi.fn(), warn: vi.fn() }));
vi.mock('@api/lib/repo-factory', () => ({ storeDb: h.storeDb }));
vi.mock('@api/lib/logger', () => ({ default: { warn: h.warn } }));

import { awaitingText } from '@api/lib/cart-landed';

describe('awaitingText', () => {
  it('answers no names, and logs, when the product read fails', async () => {
    h.storeDb.mockRejectedValue(new Error('database busy'));
    await expect(awaitingText('s1', [{ productId: 'p1' }])).resolves.toEqual([]);
    expect(h.warn).toHaveBeenCalled();
  });
});
