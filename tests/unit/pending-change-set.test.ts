/**
 * A scheduled plan change is a SET of columns. The clear helper must cover every `pending*` column of
 * store_subscriptions, so adding a column without adding it to the set fails here (not in production as a wrong amount).
 */
import { getTableColumns } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { storeSubscriptions } from '../../packages/cf-schema/src/platform/schema.generated';
import { CLEAR_PENDING_PLAN_CHANGE } from '../../apps/api/src/services/billing/pending-change';

describe('CLEAR_PENDING_PLAN_CHANGE', () => {
  it('names every pending* column of store_subscriptions, each cleared to null', () => {
    const pending = Object.keys(getTableColumns(storeSubscriptions))
      .filter(k => k.startsWith('pending'))
      .sort();
    expect(pending.length).toBeGreaterThan(0);
    expect(Object.keys(CLEAR_PENDING_PLAN_CHANGE).sort()).toEqual(pending);
    expect(Object.values(CLEAR_PENDING_PLAN_CHANGE).every(v => v === null)).toBe(true);
  });
});
