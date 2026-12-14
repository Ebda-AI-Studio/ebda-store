/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

// A shop's own returns text ("returns" page) is stored and served like the About / Privacy / Terms pages, on the built
// Worker + StoreDO: written with the same PUT, sanitised by the same renderer, public read per store, and one shop never
// sees or changes another shop's text.
let A: Merchant;
let B: Merchant;
const admin = (m: Merchant) => `/stores/${m.storeId}/pages/returns`;
const pub = (m: Merchant) => `/public/${m.storeId}/pages/returns`;

describe('own returns text on the Worker', () => {
  beforeAll(async () => {
    A = await bootstrapMerchant('rt-a', { look: false });
    B = await bootstrapMerchant('rt-b', { look: false });
  }, 180_000);

  it('no text yet: the public read says there is no page (the standard blocks show)', async () => {
    const res = await call(pub(A));
    expect(res.status, res.text).toBe(200);
    expect(res.json.data).toEqual({ page: null });
  });

  it('the text is saved, escaped on the way out and served in both languages', async () => {
    const saved = await call(admin(A), {
      method: 'PUT',
      token: A.token,
      body: {
        title: 'Returns and exchanges',
        titleAr: 'الإرجاع والاستبدال',
        contentBlocks: [{ type: 'paragraph', text: 'Shop A text <script>alert(1)</script>' }],
        contentBlocksAr: [{ type: 'paragraph', text: 'نص المتجر الأول' }],
      },
    });
    expect(saved.status, saved.text).toBe(200);
    const res = await call(pub(A));
    expect(res.status, res.text).toBe(200);
    const page = res.json.data.page;
    expect(page.slug).toBe('returns');
    expect(page.contentHtml).toContain('Shop A text');
    expect(page.contentHtml).not.toContain('<script>');
    expect(page.contentHtmlAr).toContain('نص المتجر الأول');
  });

  it('another shop does not see it, and its own text does not touch the first', async () => {
    const before = await call(pub(B));
    expect(before.json.data).toEqual({ page: null });
    const saved = await call(admin(B), {
      method: 'PUT',
      token: B.token,
      body: { contentBlocks: [{ type: 'paragraph', text: 'Shop B text' }] },
    });
    expect(saved.status, saved.text).toBe(200);
    const b = (await call(pub(B))).json.data.page;
    const a = (await call(pub(A))).json.data.page;
    expect(b.contentHtml).toContain('Shop B text');
    expect(b.contentHtml).not.toContain('Shop A text');
    expect(a.contentHtml).toContain('Shop A text');
    expect(a.contentHtml).not.toContain('Shop B text');
  });

  it("a shop owner cannot write another shop's returns page", async () => {
    const res = await call(admin(A), {
      method: 'PUT',
      token: B.token,
      body: { contentBlocks: [{ type: 'paragraph', text: 'intruder' }] },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const a = (await call(pub(A))).json.data.page;
    expect(a.contentHtml).not.toContain('intruder');
  });

  it('switched off: the public read answers 410 and nothing falls back', async () => {
    const off = await call(admin(B), {
      method: 'PUT',
      token: B.token,
      body: { isPublished: false },
    });
    expect(off.status, off.text).toBe(200);
    const res = await call(pub(B));
    expect(res.status).toBe(410);
    expect((await call(pub(A))).status).toBe(200);
  });
});
