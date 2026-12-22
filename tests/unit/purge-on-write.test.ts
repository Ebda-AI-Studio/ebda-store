import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const revalidate = vi.hoisted(() => vi.fn());
vi.mock('../../apps/api/src/lib/revalidate-storefront', () => ({
  revalidateStorefront: revalidate,
}));

import { purgeStorefrontAfterWrite } from '../../apps/api/src/lib/purge-on-write';

const run = (method: string, status: number, storeId = 'store-1') => {
  const res = Object.assign(new EventEmitter(), { statusCode: status });
  const next = vi.fn();
  purgeStorefrontAfterWrite('storeId')(
    { method, params: { storeId } } as never,
    res as never,
    next
  );
  expect(next).toHaveBeenCalledOnce();
  res.emit('finish');
};

describe('purgeStorefrontAfterWrite (register row 3517 a/c)', () => {
  beforeEach(() => revalidate.mockClear());

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'a successful %s drops the store layout tag',
    method => {
      run(method, 200);
      expect(revalidate).toHaveBeenCalledWith({ tags: ['layout:store-1'] });
    }
  );
  it('a read purges nothing', () => {
    run('GET', 200);
    expect(revalidate).not.toHaveBeenCalled();
  });
  it('a failed write purges nothing', () => {
    run('PUT', 422);
    run('POST', 500);
    expect(revalidate).not.toHaveBeenCalled();
  });
  it('purges only the store named in the path', () => {
    run('POST', 201, 'store-9');
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(revalidate).toHaveBeenCalledWith({ tags: ['layout:store-9'] });
  });
});

describe('the hook is mounted where the register row says it was missing', () => {
  it('shipping.routes and store.routes (faqs, howtos) use it', async () => {
    const { readFileSync } = await import('node:fs');
    const ship = readFileSync('apps/api/src/routes/shipping.routes.ts', 'utf8');
    const store = readFileSync('apps/api/src/routes/store.routes.ts', 'utf8');
    expect(ship).toMatch(
      /router\.use\('\/:storeId\/shipping', purgeStorefrontAfterWrite\('storeId'\)\)/
    );
    expect(store).toMatch(/router\.use\('\/:id\/faqs', purgeStorefrontAfterWrite\('id'\)\)/);
    expect(store).toMatch(/router\.use\('\/:id\/howtos', purgeStorefrontAfterWrite\('id'\)\)/);
  });
});
