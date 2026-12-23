/** Register 3798: an anonymous `/stores/<id>/layout` read with no x-store-id sends no rate-limit hit to the Durable Object. */
import { afterEach, describe, expect, it } from 'vitest';
import { plannedPublicHits } from '../../apps/api/src/middleware/public-limit-prefetch';
import { clearCfBindings, setCfBindings } from '../../apps/api/src/cf/bindings';

const limiter = { limit: async () => ({ success: true }) };

describe('layout read without x-store-id', () => {
  afterEach(() => clearCfBindings());

  it('plans only the store-miss peek', () => {
    setCfBindings({ PUBLIC_IP_LIMITER: limiter, PUBLIC_TENANT_LIMITER: limiter } as never);
    const planned = plannedPublicHits({
      method: 'GET',
      path: '/stores/store_1/layout',
      headers: {},
      query: {},
      ip: '203.0.113.7',
    } as never);
    expect(planned.hits).toEqual([]);
    expect(planned.peeks).toHaveLength(1);
  });
});
