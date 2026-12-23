/** QA 2026-12-14 (platform): Recent Stores listed showroom stores; Audit Logs said "Changed something in a store (ID: 080fffa8)" with no name. */
import { describe, it, expect } from 'vitest';
import { auditTargetStoreId, firstRealStoreIds } from '../../apps/api/src/lib/platform-lists';

describe('platform Recent Stores skips showroom (demo) stores', () => {
  it('keeps the first n real stores, in order, and drops demo ones', async () => {
    const demo = new Set(['dahab', 'lamma']);
    const keep = await firstRealStoreIds(
      ['dahab', 'yupa', 'lamma', 'amelia', 'x', 'y'],
      3,
      async id => demo.has(id)
    );
    expect([...keep]).toEqual(['yupa', 'amelia', 'x']);
  });
});

describe('audit log names the target store', () => {
  it.each(['page.deleted', 'page.saved'])('resolves %s from the route’s recorded store', action => {
    const pageEvent = {
      action,
      resourceType: 'page',
      resourceId: 'sample-page',
      storeId: null,
      details: { storeId: 's1' },
    };
    expect(auditTargetStoreId(pageEvent)).toBe('s1');
    expect(auditTargetStoreId({ ...pageEvent, storeId: 's2' })).toBe('s2');
    expect(auditTargetStoreId({ ...pageEvent, action: 'unrelated.action' })).toBeNull();
    expect(auditTargetStoreId({ ...pageEvent, details: { storeId: { id: 's1' } } })).toBeNull();
  });
  it('uses storeId, else the resourceId of a store resource, else nothing', () => {
    expect(auditTargetStoreId({ storeId: 's1', resourceType: 'product', resourceId: 'p' })).toBe(
      's1'
    );
    expect(
      auditTargetStoreId({ storeId: null, resourceType: 'store', resourceId: '080fffa8' })
    ).toBe('080fffa8');
    expect(auditTargetStoreId({ resourceType: 'store_access', resourceId: 's2' })).toBe('s2');
    expect(auditTargetStoreId({ resourceType: 'user', resourceId: 'u1' })).toBeNull();
  });
});
