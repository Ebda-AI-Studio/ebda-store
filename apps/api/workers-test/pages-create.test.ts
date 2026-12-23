/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

// Register row 511 (AI "create a page"): the merchant saves a reviewed proposal through POST /stores/:id/pages, which only CREATES.
// On the built Worker with real routes and store scope: the draft is unpublished, an existing slug is 409 and untouched, a standard page's
// slug is refused, the same slug in two stores is two pages, and one store's admin cannot create in another store.
let A: Merchant;
let B: Merchant;
const SLUG = 'size-guide';
const list = (m: Merchant) => `/stores/${m.storeId}/pages`;
const page = (m: Merchant, slug = SLUG) => `/stores/${m.storeId}/pages/${slug}`;
const create = (m: Merchant, body: Record<string, unknown>, token = m.token, target = m) =>
  call(list(target), { method: 'POST', token, body });
const blocks = (text: string) => [{ type: 'paragraph', text }];

describe('creating a custom page never overwrites', () => {
  beforeAll(async () => {
    A = await bootstrapMerchant('pgc-a', { look: false, live: false });
    B = await bootstrapMerchant('pgc-b', { look: false, live: false });
  }, 180_000);

  it('creates an UNPUBLISHED draft with the blocks it was given', async () => {
    const r = await create(A, {
      slug: SLUG,
      title: 'Size guide',
      titleAr: 'دليل المقاسات',
      contentBlocks: blocks('A first'),
    });
    expect(r.status, r.text).toBe(201);
    expect(r.json.data.page).toMatchObject({ slug: SLUG, title: 'Size guide', isPublished: false });
    const got = await call(page(A), { token: A.token });
    expect(got.status, got.text).toBe(200);
    expect(got.json.data.page.isPublished).toBe(false);
    expect(got.json.data.page.contentBlocks).toEqual(blocks('A first'));
  });

  it('a second create of the same slug is 409 PAGE_EXISTS and the first page is untouched', async () => {
    const r = await create(A, { slug: SLUG, title: 'Hijack', contentBlocks: blocks('A second') });
    expect(r.status, r.text).toBe(409);
    expect(r.json.error.code).toBe('PAGE_EXISTS');
    const got = await call(page(A), { token: A.token });
    expect(got.json.data.page.title).toBe('Size guide');
    expect(got.json.data.page.contentBlocks).toEqual(blocks('A first'));
  });

  it('two creates of one slug at once: exactly one wins', async () => {
    const [x, y] = await Promise.all([
      create(A, { slug: 'race-page', title: 'x', contentBlocks: blocks('x') }),
      create(A, { slug: 'race-page', title: 'y', contentBlocks: blocks('y') }),
    ]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
  });

  it("a standard page's slug is refused (those are edited, not created)", async () => {
    const r = await create(A, { slug: 'privacy', title: 'x', contentBlocks: blocks('x') });
    expect(r.status, r.text).toBe(400);
    expect(r.json.error.code).toBe('PAGE_SLUG_RESERVED');
  });

  it('a bad slug and an unknown key are refused', async () => {
    expect((await create(A, { slug: 'Bad Slug!', title: 'x' })).status).toBe(400);
    expect(
      (await create(A, { slug: 'ok-slug', title: 'x', surprise: 1 })).status
    ).toBeGreaterThanOrEqual(400);
  });

  it('the same slug in the other store is a separate page, not a conflict', async () => {
    const r = await create(B, { slug: SLUG, title: 'B guide', contentBlocks: blocks('B first') });
    expect(r.status, r.text).toBe(201);
    expect((await call(page(B), { token: B.token })).json.data.page.title).toBe('B guide');
    expect((await call(page(A), { token: A.token })).json.data.page.title).toBe('Size guide');
  });

  it("A's admin cannot create a page in B's store: refused, nothing written", async () => {
    const r = await create(B, { slug: 'planted', title: 'x', contentBlocks: blocks('x') }, A.token);
    expect(r.status, r.text).toBe(403);
    expect((await call(page(B, 'planted'), { token: B.token })).status).toBe(404);
  });

  it('needs a signed-in store admin', async () => {
    const r = await call(list(A), { method: 'POST', body: { slug: 'anon', title: 'x' } });
    expect(r.status).toBe(401);
  });
});
