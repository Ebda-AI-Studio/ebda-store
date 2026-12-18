/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

// POST /public/pricing/resolve is what the product LIST cards call (one batch per page) to paint a signed-in buyer's own price.
// Tenant scope: it resolves ids inside the request's store ONLY, so an id from store B answers nothing for store A. Capped at 50
// ids, and never cacheable (it carries a buyer-specific price).
const mkProduct = async (m: Merchant) => {
  const r = await call(`/stores/${m.storeId}/products`, {
    method: 'POST',
    token: m.token,
    body: { name: `rs ${crypto.randomUUID().slice(0, 6)}`, price: 5000, status: 'active' },
  });
  expect(r.status, r.text).toBe(201);
  return (r.json.data.product ?? r.json.data).id as string;
};
const resolve = (storeId: string, items: unknown[]) =>
  call('/public/pricing/resolve', {
    method: 'POST',
    headers: { 'x-store-id': storeId },
    body: { items },
  });

describe('POST /public/pricing/resolve is tenant-scoped (list-card member prices)', () => {
  let A: Merchant;
  let B: Merchant;
  let a1: string;
  let b1: string;
  beforeAll(async () => {
    A = await bootstrapMerchant('pr-a', { look: false });
    B = await bootstrapMerchant('pr-b', { look: false });
    a1 = await mkProduct(A);
    b1 = await mkProduct(B);
  }, 120_000);

  it("an id from store B returns nothing for store A, A's own id is priced", async () => {
    const r = await resolve(A.storeId, [
      { productId: a1, qty: 1 },
      { productId: b1, qty: 1 },
    ]);
    expect(r.status, r.text).toBe(200);
    const ids = r.json.data.prices.map((p: { productId: string }) => p.productId);
    expect(ids).toEqual([a1]);
    expect(r.text).not.toContain(b1);
    // and the other way round
    const back = await resolve(B.storeId, [{ productId: a1, qty: 1 }]);
    expect(back.json.data.prices).toEqual([]);
  });

  it('is never cacheable, and refuses more than 50 ids', async () => {
    const ok = await resolve(A.storeId, [{ productId: a1, qty: 1 }]);
    expect(ok.headers.get('cache-control')).toContain('no-store');
    const many = await resolve(
      A.storeId,
      Array.from({ length: 51 }, () => ({ productId: a1, qty: 1 }))
    );
    expect(many.status).toBe(400);
  });
});
