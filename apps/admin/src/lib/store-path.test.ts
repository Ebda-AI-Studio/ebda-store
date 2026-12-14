import { describe, expect, it } from 'vitest';
import { storeIdFromPath } from './store-path';

describe('storeIdFromPath (3351)', () => {
  it('a real store id is returned', () => {
    expect(storeIdFromPath('/stores/abc-123/products')).toBe('abc-123');
    expect(storeIdFromPath('/stores/abc-123')).toBe('abc-123');
  });
  it('the creation flow and the route token name no store', () => {
    expect(storeIdFromPath('/stores/new')).toBeNull();
    expect(storeIdFromPath('/stores/new/products')).toBeNull();
    expect(storeIdFromPath('/stores/[id]/orders')).toBeNull();
    expect(storeIdFromPath('/stores')).toBeNull();
    expect(storeIdFromPath('/orders')).toBeNull();
  });
});
