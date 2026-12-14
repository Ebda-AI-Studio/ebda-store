import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  it('AdminLayout resolves the nav store through it and drops the store menu when there is none', () => {
    const src = readFileSync(join(__dirname, '../components/AdminLayout.tsx'), 'utf8');
    expect(src).toContain('storeIdFromPath(pathname)');
    expect(src).toMatch(/mode === 'store_admin' && !navStoreId\) return false/);
  });
});
