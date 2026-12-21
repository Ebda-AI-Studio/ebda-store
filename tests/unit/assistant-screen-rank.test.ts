/**
 * show_me_where ranking (register row 3673): a "cancel" request must never be pointed at the Backorders screen because the word
 * "order" sits inside "Backorders" / "ordered". Words match whole words of a screen's title and examples. Runs on the real registry.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(),
  storeSmartLayer: vi.fn(),
  storeRepo: vi.fn(),
}));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));

import { rankScreens } from '@api/smart-layer/screen-rank';
import { loadStoreRegistry, storeRegistry } from '@api/smart-layer/registry';

await loadStoreRegistry();
const live = [...storeRegistry().caps.values()].filter(
  c => c.status === 'live' && c.policy !== 'forbidden'
);
const ids = (q: string) => rankScreens(q, live).map(c => c.id);

describe('show_me_where ranks whole words, not pieces of words', () => {
  it.each(['Cancel order', 'cancel order 1042', 'I want to cancel an order'])(
    '%s: the cancel screen, and not Backorders',
    q => {
      const hits = ids(q);
      expect(hits[0]).toBe('order.cancel');
      expect(hits.slice(0, 3)).not.toContain('inventory.backorders');
    }
  );

  it('Arabic: «الغي الاوردر ده» finds the cancel screen first', () => {
    expect(ids('الغي الاوردر ده')[0]).toBe('order.cancel');
  });

  it('the Backorders screen is still found by its own words', () => {
    expect(ids('Backorders')).toContain('inventory.backorders');
    expect(ids('customer ordered an out-of-stock item')).toContain('inventory.backorders');
  });

  it('a plural still matches its singular: "orders" finds the order cancel screen', () => {
    expect(ids('orders')).toContain('order.cancel');
  });
});
