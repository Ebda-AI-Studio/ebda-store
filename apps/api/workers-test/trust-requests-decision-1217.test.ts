/// <reference types="@cloudflare/vitest-pool-workers/types" />
// @runtime: workers
/**
 * PROOF-TESTS-1217 row 614: the trust-requests decision path on the built Worker + D1 (the unit tests for it use a fake database).
 * A merchant files a request; the super admin lists it, resolves one and rejects another; only a super admin can decide (the
 * merchant and a merchant of ANOTHER store are refused and nothing changes); another store cannot see it or file into it;
 * a request is decided once.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { accessToken, authState } from './helpers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

type Req = { id: string; status: string; kind: string; storeId: string | null };

describe('trust requests: file, list, decide', () => {
  let a: Merchant;
  let b: Merchant;
  let su = '';

  beforeAll(async () => {
    a = await bootstrapMerchant('trust-a', { live: false, look: false });
    b = await bootstrapMerchant('trust-b', { live: false, look: false });
    await authState('user:tv:super-trust', [['set', 'user:tv:super-trust', '0', {}]]);
    su = await accessToken({ userId: 'super-trust', jti: 'j-trust-su', role: 'super_admin' });
  }, 180_000);

  const file = async (shop: Merchant, message: string) => {
    const r = await call(`/stores/${shop.storeId}/support-requests`, {
      method: 'POST',
      token: shop.token,
      body: { topic: 'billing', message },
    });
    expect(r.status, r.text).toBeLessThan(300);
    return r.json.data.request?.id ?? r.json.data.id;
  };
  const listFor = async (storeId: string) => {
    const r = await call(`/admin/trust-requests?kind=support&status=open&storeId=${storeId}`, {
      token: su,
    });
    expect(r.status, r.text).toBe(200);
    return r.json.data.rows as Req[];
  };
  const one = async (id: string) =>
    (await call(`/admin/trust-requests/${id}`, { token: su })).json.data.request as Req;

  it('the merchant files a request; the super admin sees it, for that store only', async () => {
    const id = await file(a, 'my payout did not arrive');
    expect(id).toBeTruthy();
    expect((await listFor(a.storeId)).map(r => r.id)).toContain(id);
    expect(await listFor(b.storeId)).toEqual([]); // the other store's view has none of it
  });

  it("another store's merchant cannot file into this store, and no merchant can read or decide the queue", async () => {
    const id = await file(a, 'second message');
    const into = await call(`/stores/${a.storeId}/support-requests`, {
      method: 'POST',
      token: b.token,
      body: { topic: 'billing', message: 'trying to file into a store that is not mine' },
    });
    expect([403, 404], into.text).toContain(into.status);
    for (const who of [a, b]) {
      const read = await call(`/admin/trust-requests/${id}`, { token: who.token });
      expect([read.status, who.slug]).toEqual([403, who.slug]);
      for (const action of ['resolve', 'reject']) {
        const r = await call(`/admin/trust-requests/${id}/${action}`, {
          method: 'POST',
          token: who.token,
          body: {},
        });
        expect([r.status, who.slug, action]).toEqual([403, who.slug, action]);
      }
    }
    expect((await one(id)).status).toBe('open'); // nothing changed
  });

  it('the super admin resolves one and rejects another; a decided request is 409; the list follows', async () => {
    const toResolve = await file(a, 'please look at my plan');
    const toReject = await file(a, 'please look at my orders');
    const done = await call(`/admin/trust-requests/${toResolve}/resolve`, {
      method: 'POST',
      token: su,
      body: {},
    });
    expect([done.status, done.json?.data?.status]).toEqual([200, 'resolved']);
    const refused = await call(`/admin/trust-requests/${toReject}/reject`, {
      method: 'POST',
      token: su,
      body: {},
    });
    expect([refused.status, refused.json?.data?.status]).toEqual([200, 'rejected']);
    expect((await one(toResolve)).status).toBe('resolved');
    expect((await one(toReject)).status).toBe('rejected');
    // decided once
    const again = await call(`/admin/trust-requests/${toResolve}/reject`, {
      method: 'POST',
      token: su,
      body: {},
    });
    expect([again.status, again.json?.error?.code]).toEqual([409, 'TRUST_REQUEST_NOT_OPEN']);
    expect((await one(toResolve)).status).toBe('resolved');
    // neither is open any more
    const open = (await listFor(a.storeId)).map(r => r.id);
    expect(open).not.toContain(toResolve);
    expect(open).not.toContain(toReject);
  });
});
