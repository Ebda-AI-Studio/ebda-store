/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

// Two stores on the built Worker, real routes, real requireStoreAccess and store scope (no mocks of the thing under test).
// A store admin of store A who calls DELETE or PUT on store B's page is refused and B's page is unchanged; with the SAME slug
// in both stores, deleting A's page leaves B's.
let A: Merchant;
let B: Merchant;
const SLUG = 'two-store-page';
const page = (m: Merchant, slug = SLUG) => `/stores/${m.storeId}/pages/${slug}`;
const save = (m: Merchant, title: string, token = m.token, target = m) =>
  call(page(target), {
    method: 'PUT',
    token,
    body: {
      title,
      isPublished: true,
      contentBlocks: [{ type: 'paragraph', text: title }],
    },
  });
const read = (m: Merchant) => call(page(m), { token: m.token });

describe('custom pages never cross stores', () => {
  beforeAll(async () => {
    A = await bootstrapMerchant('pcs-a', { look: false, live: false });
    B = await bootstrapMerchant('pcs-b', { look: false, live: false });
    expect((await save(A, 'A page')).status).toBe(200);
    expect((await save(B, 'B page')).status).toBe(200);
  }, 180_000);

  it("A's admin cannot delete B's page: refused, B's page unchanged", async () => {
    const res = await call(page(B), { method: 'DELETE', token: A.token });
    expect(res.status, res.text).toBe(403);
    const b = await read(B);
    expect(b.status, b.text).toBe(200);
    expect(b.json.data.page.title).toBe('B page');
  });

  it("A's admin cannot overwrite B's page: refused, B's page unchanged", async () => {
    const res = await save(B, 'hijacked', A.token);
    expect(res.status, res.text).toBe(403);
    const b = await read(B);
    expect(b.json.data.page.title).toBe('B page');
  });

  it("with the same slug in both stores, deleting A's page leaves B's", async () => {
    const del = await call(page(A), { method: 'DELETE', token: A.token });
    expect(del.status, del.text).toBe(200);
    expect((await read(A)).status).toBe(404);
    const b = await read(B);
    expect(b.status, b.text).toBe(200);
    expect(b.json.data.page.title).toBe('B page');
    const publicB = await call(`/public/${B.storeId}/pages/${SLUG}`);
    expect(publicB.json.data.page?.title).toBe('B page');
  });
});
