/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Ruling DEMO-REGEN-1: the demo images channel on REAL rows (a product photo, a swatch, a category image) on StoreDOs, workerd + D1:
 * positive rewrite with read-back, 409 on a wrong `from`, a row id of ANOTHER demo store refused, a non-demo store refused, and a
 * re-run after a mid-batch stop completes the rest and changes nothing twice.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/demo-home-images.test.ts
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { httpClient, seedImages } from '../../../scripts/storedemo/seed-home-do-lib.mjs';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

type DoAnswer = { ok: true; json: string } | { ok: false; code: string };
const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  E2E_DB: string;
  DEMO_SEED_TOKEN: string;
  PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): { applySettings(storeId: string, fieldsJson: string): Promise<DoAnswer> };
  };
};
const ORIGIN = 'https://api.ebda.app';
const http = httpClient(ORIGIN, e.DEMO_SEED_TOKEN, ((u: string, i?: RequestInit) =>
  e.API.fetch(u, i)) as typeof fetch);
const P = (slug: string) => `/api/v1/internal/demo-home/${slug}/images`;

async function makeDemo(m: Merchant) {
  await e.PLATFORM_DB.prepare('UPDATE stores SET is_demo = 1 WHERE id = ?1').bind(m.storeId).run();
  const r = await e.STORE_DO.get(e.STORE_DO.idFromName(m.storeId)).applySettings(
    m.storeId,
    JSON.stringify({ isDemo: true })
  );
  expect(r.ok).toBe(true);
}
async function catalogue(m: Merchant, tpl: string, tag: string) {
  const base = `https://media.ebda.app/demo/${tpl}`;
  const cat = await call(`/stores/${m.storeId}/categories`, {
    method: 'POST',
    token: m.token,
    body: { name: `Cat ${tag}`, image: `${base}/cat-${tag}.webp` },
  });
  expect(cat.status, cat.text).toBeLessThan(300);
  const prod = await call(`/stores/${m.storeId}/products`, {
    method: 'POST',
    token: m.token,
    body: {
      name: `Prod ${tag}`,
      price: 1000,
      status: 'active',
      inventory: 3,
      images: [{ url: `${base}/p-${tag}-1.webp` }, { url: `${base}/p-${tag}-2.webp` }],
    },
  });
  expect(prod.status, prod.text).toBeLessThan(300);
  const pid = (prod.json.data.product ?? prod.json.data).id as string;
  const opt = await call(`/stores/${m.storeId}/products/${pid}/options`, {
    method: 'POST',
    token: m.token,
    body: { name: 'Colour', values: [{ value: 'Rose', swatchImageUrl: `${base}/sw-${tag}.webp` }] },
  });
  expect(opt.status, opt.text).toBeLessThan(300);
  return base;
}
const h = (name: string, tag: string) => `${name}-${tag}.12345678.webp`;

describe.skipIf(e.E2E_DB === '1')('demo images channel on real rows', () => {
  let a: Merchant, b: Merchant, shop: Merchant;
  let tplA = '';
  it('fixture: two demo stores with a category, a product with two photos and a swatch, and a real shop', async () => {
    a = await bootstrapMerchant('dhia', { live: false, look: false });
    b = await bootstrapMerchant('dhib', { live: false, look: false });
    shop = await bootstrapMerchant('dhis', { live: false, look: false });
    await makeDemo(a);
    await makeDemo(b);
    tplA = (await http('GET', P(a.slug))).template as string;
    expect(tplA).toMatch(/^[a-z]+$/);
    await catalogue(a, tplA, 'a');
    await catalogue(b, tplA, 'b');
  });

  it('GET lists the four photo urls of the store (and only its own)', async () => {
    const r = await http('GET', P(a.slug));
    const urls = (r.rows as Array<{ kind: string; url: string }>).map(
      x => `${x.kind}:${x.url.split('/').pop()}`
    );
    expect(urls.sort()).toEqual(
      [
        'category:cat-a.webp',
        'productImage:p-a-1.webp',
        'productImage:p-a-2.webp',
        'swatch:sw-a.webp',
      ].sort()
    );
  });

  it('a non-demo store is refused for reads and writes', async () => {
    await expect(http('GET', P(shop.slug))).rejects.toThrow(/NOT_DEMO/);
    await expect(
      http('PUT', P(shop.slug), { updates: [{ kind: 'category', id: 'x', from: 'a', to: 'b' }] })
    ).rejects.toThrow(/NOT_DEMO/);
  });

  it('409 on a wrong `from` for an existing row, and nothing is written', async () => {
    const before = await http('GET', P(a.slug));
    const row = before.rows[0];
    await expect(
      http('PUT', P(a.slug), {
        updates: [
          {
            kind: row.kind,
            id: row.id,
            from: row.url.replace('.webp', '-nope.webp'),
            to: row.url.replace('.webp', '.12345678.webp'),
          },
        ],
      })
    ).rejects.toThrow(/STALE|409/);
    expect((await http('GET', P(a.slug))).rows).toEqual(before.rows);
  });

  it('a row id of ANOTHER demo store is refused (409) and store B is untouched', async () => {
    const rowsB = (await http('GET', P(b.slug))).rows as Array<{
      kind: string;
      id: string;
      url: string;
    }>;
    const victim = rowsB.find(r => r.kind === 'category')!;
    await expect(
      http('PUT', P(a.slug), {
        updates: [
          {
            kind: 'category',
            id: victim.id,
            from: victim.url,
            to: victim.url.replace('.webp', '.12345678.webp'),
          },
        ],
      })
    ).rejects.toThrow(/STALE|409/);
    expect((await http('GET', P(b.slug))).rows).toEqual(rowsB);
  });

  it('a re-run after a mid-batch stop completes the rest and changes nothing twice', async () => {
    const rows = (await http('GET', P(a.slug))).rows as Array<{
      kind: string;
      id: string;
      url: string;
    }>;
    const upd = rows.map(r => ({
      kind: r.kind,
      id: r.id,
      from: r.url,
      to: r.url.replace(/\.webp$/, '.12345678.webp'),
    }));
    // the batch stopped after the first two rows
    const first = await http('PUT', P(a.slug), { updates: upd.slice(0, 2) });
    expect(first).toMatchObject({ updated: 2, skipped: 0 });
    // re-run of the WHOLE batch: the two done rows are not written again, the other two are
    const again = await http('PUT', P(a.slug), { updates: upd });
    expect(again).toMatchObject({ updated: 2, skipped: 2 });
    const after = (await http('GET', P(a.slug))).rows as Array<{ id: string; url: string }>;
    for (const u of upd) expect(after.find(r => r.id === u.id)!.url).toBe(u.to);
    const third = await http('PUT', P(a.slug), { updates: upd });
    expect(third).toMatchObject({ updated: 0, skipped: 4 });
  });

  it('seedImages end to end: dry run lists the diff, apply repoints, a second run is unchanged, unmapped files are reported not fatal', async () => {
    const base = `https://media.ebda.app/demo/${tplA}`;
    const spec = { slug: b.slug, template: tplA };
    const resolve = (n: string) => {
      if (n === 'sw-b.webp') throw new Error('not in manifest');
      return n.replace(/\.webp$/, '.87654321.webp');
    };
    const logicalName = (f: string) =>
      /^(.+?)(?:\.[0-9a-f]{8})?(\.webp)$/.exec(f)?.slice(1, 3).join('') ?? null;
    const demoSlugs = new Set([b.slug]);
    const dry = await seedImages(spec, {
      http,
      apply: false,
      base,
      resolve,
      logicalName,
      demoSlugs,
    });
    expect(dry.status).toBe('would-change');
    expect(dry.line).toContain('WOULD repoint 3');
    expect(dry.line).toContain('unmapped (left unchanged): sw-b.webp');
    const done = await seedImages(spec, {
      http,
      apply: true,
      base,
      resolve,
      logicalName,
      demoSlugs,
    });
    expect(done.status).toBe('updated');
    const rows = (await http('GET', P(b.slug))).rows as Array<{ kind: string; url: string }>;
    expect(rows.find(r => r.kind === 'swatch')!.url.endsWith('sw-b.webp')).toBe(true);
    expect(rows.filter(r => r.url.endsWith('.87654321.webp'))).toHaveLength(3);
    expect(
      (await seedImages(spec, { http, apply: true, base, resolve, logicalName, demoSlugs })).status
    ).toBe('unchanged');
  });
});
