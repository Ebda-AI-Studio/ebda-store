import { describe, expect, it } from 'vitest';
import { htmlToText } from '../../apps/api/src/lib/shopify/html-text';
import {
  mapCollection,
  mapPage,
  mapProduct,
  normalizeTags,
  safeImageUrl,
} from '../../apps/api/src/lib/shopify/mappers';
import { shopifyProductSchema } from '../../apps/api/src/lib/shopify/schemas';

/** Synthetic shapes modelled on measured public feeds (docs/ebda/research/shopify-public-endpoints.md). No real catalogue data. */
function product(over: Record<string, unknown> = {}) {
  return shopifyProductSchema.parse({
    id: 1001,
    title: 'Wool Runner',
    handle: 'Wool-Runner',
    body_html: '<p>Soft &amp; light</p><ul><li>Merino</li><li>Vegan</li></ul>',
    product_type: 'Shoes',
    vendor: 'Acme',
    tags: ['new', 'New', 'wool'],
    options: [{ name: 'Size', position: 1, values: ['8', '9'] }],
    variants: [
      {
        id: 1,
        option1: '8',
        sku: 'A-8',
        price: '130.00',
        compare_at_price: '160.00',
        grams: 978,
        available: false,
      },
      {
        id: 2,
        option1: '9',
        sku: 'A-9',
        price: '120.50',
        compare_at_price: null,
        grams: 1000,
        available: true,
      },
    ],
    images: [
      { id: 5, src: 'https://cdn.example.com/b.png?v=2', position: 2 },
      { id: 4, src: 'https://cdn.example.com/a.png?v=1', position: 1 },
    ],
    ...over,
  });
}

function ok(p: ReturnType<typeof product>, currency: string | null = 'EGP') {
  const r = mapProduct(p, { currency });
  if (!r.ok) throw new Error(`skipped: ${r.reason}`);
  return r.product;
}

describe('mapProduct', () => {
  it('maps options, variants, piasters, lowest price and compare-at of that variant', () => {
    const m = ok(product());
    expect(m.status).toBe('draft');
    expect(m.slug).toBe('wool-runner');
    expect(m.price).toBe(12050);
    expect(m.compareAtPrice).toBeNull(); // the cheapest variant has no compare-at
    expect(m.options).toEqual([{ name: 'Size', values: ['8', '9'] }]);
    expect(
      m.variants.map(v => [v.title, v.price, v.compareAtPrice, v.weightKg, v.availableAtSource])
    ).toEqual([
      ['8', 13000, 16000, 0.978, false],
      ['9', 12050, null, 1, true],
    ]);
    expect(m.tags).toEqual(['new', 'wool']);
    expect(m.images.map(i => [i.src, i.position])).toEqual([
      ['https://cdn.example.com/a.png?v=1', 0],
      ['https://cdn.example.com/b.png?v=2', 1],
    ]);
    expect(m.description).toBe('Soft & light\n\n- Merino\n- Vegan');
    expect(m.flags).toContain('STOCK_UNKNOWN');
    expect(m.flags).not.toContain('PRICE_CURRENCY_MISMATCH');
  });

  it('a Default Title product has no option or variant rows and carries sku/weight itself', () => {
    const m = ok(
      product({
        options: [{ name: 'Title', values: ['Default Title'] }],
        variants: [
          {
            id: 9,
            option1: 'Default Title',
            sku: 'S-1',
            barcode: '123',
            price: '49.00',
            grams: 544,
          },
        ],
      })
    );
    expect(m.options).toEqual([]);
    expect(m.variants).toEqual([]);
    expect([m.sku, m.barcode, m.weightKg, m.price]).toEqual(['S-1', '123', 0.544, 4900]);
  });

  it('keeps compare-at only when greater than price and flags a dropped one', () => {
    const m = ok(
      product({
        options: [{ name: 'Title', values: ['Default Title'] }],
        variants: [{ id: 1, price: '10.00', compare_at_price: '10.00' }],
      })
    );
    expect(m.compareAtPrice).toBeNull();
    expect(m.flags).toContain('COMPARE_AT_DROPPED');
  });

  it('never converts currency: non-EGP keeps the typed amount and is flagged; unknown currency is flagged too', () => {
    const usd = ok(product(), 'USD');
    expect(usd.price).toBe(12050);
    expect(usd.flags).toContain('PRICE_CURRENCY_MISMATCH');
    const unknown = ok(product(), null);
    expect(unknown.flags).toContain('CURRENCY_UNKNOWN');
    expect(unknown.flags).not.toContain('PRICE_CURRENCY_MISMATCH');
  });

  it.each([
    ['12.500', 'PRICE_AMBIGUOUS_DECIMALS'],
    ['abc', 'PRICE_INVALID'],
    ['-5.00', 'PRICE_NEGATIVE'],
    ['', 'PRICE_REQUIRED'],
    ['99999999999.00', 'PRICE_INVALID'],
  ])('skips a product whose price is %j with %s', (price, reason) => {
    const r = mapProduct(product({ options: [], variants: [{ id: 1, price }] }), {
      currency: 'EGP',
    });
    expect(r).toMatchObject({ ok: false, reason });
  });

  it('skips more than 100 variants', () => {
    const variants = Array.from({ length: 101 }, (_, i) => ({
      id: i + 1,
      option1: String(i),
      price: '1.00',
    }));
    expect(mapProduct(product({ variants }), { currency: 'EGP' })).toMatchObject({
      ok: false,
      reason: 'VARIANT_LIMIT',
    });
  });

  it('keeps Arabic handles and titles; Arabic title fills nameAr', () => {
    const m = ok(
      product({
        title: 'حذاء رياضي',
        handle: encodeURIComponent('حذاء-رياضي'),
        options: [],
        variants: [{ id: 1, price: '5.00' }],
      })
    );
    expect(m.slug).toBe('حذاء-رياضي');
    expect(m.nameAr).toBe('حذاء رياضي');
  });

  it('falls back to the title then the id when the handle yields no slug', () => {
    expect(ok(product({ handle: '!!!' })).slug).toBe('wool-runner');
    expect(ok(product({ handle: '!!!', title: '???' })).slug).toBe('product-1001');
    expect(ok(product({ handle: '!!!' })).flags).toContain('SLUG_ADJUSTED');
  });

  it('rejects non-https and credentialed image URLs and flags them', () => {
    const m = ok(
      product({
        images: [
          { src: 'javascript:alert(1)' },
          { src: 'http://x.test/a.png' },
          { src: 'data:image/png;base64,AAAA' },
          { src: 'https://u:p@x.test/a.png' },
          { src: '//cdn.example.com/ok.png', position: 1 },
        ],
      })
    );
    expect(m.images.map(i => i.src)).toEqual(['https://cdn.example.com/ok.png']);
    expect(m.flags).toContain('IMAGE_URL_REJECTED');
  });

  it('truncates images beyond the cap and dedupes the same URL', () => {
    const images = Array.from({ length: 40 }, (_, i) => ({
      src: `https://cdn.example.com/${i}.png`,
      position: i,
    }));
    const m = ok(product({ images: [...images, images[0]] }));
    expect(m.images).toHaveLength(30);
    expect(m.flags).toContain('IMAGES_TRUNCATED');
  });

  it('accepts a legacy comma string for tags and caps overlong ones', () => {
    expect(normalizeTags('a, b ,a,,' + 'x'.repeat(60))).toEqual(['a', 'b']);
  });
});

describe('schemas tolerate drift but not garbage', () => {
  it('ignores unknown keys and a missing alt; rejects a product without variants or a price', () => {
    expect(shopifyProductSchema.safeParse({ ...product(), brand_new_field: 1 }).success).toBe(true);
    expect(
      shopifyProductSchema.safeParse({ id: 1, title: 't', handle: 'h', variants: [] }).success
    ).toBe(false);
    expect(
      shopifyProductSchema.safeParse({ id: 1, title: 't', handle: 'h', variants: [{ id: 1 }] })
        .success
    ).toBe(false);
  });
});

describe('htmlToText', () => {
  it('drops script/style/iframe whole, strips tags and decodes entities; output is never HTML', () => {
    const t = htmlToText(
      '<p onclick="x()">Hi&nbsp;<b>there</b></p><script>alert(1)</script><style>p{}</style><iframe src="//e"></iframe><img src=x onerror=y>&lt;script&gt;'
    );
    expect(t).toBe('Hi there\n<script>'); // the decoded literal is text; it is rendered escaped by React
    expect(t).not.toMatch(/alert|onclick|onerror|iframe/);
  });
  it('is linear on hostile input', () => {
    const t0 = Date.now();
    htmlToText('<'.repeat(200_000) + '<script>'.repeat(20_000));
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('caps the length', () => {
    expect(htmlToText('a'.repeat(50_000), 100)).toHaveLength(100);
  });
});

describe('collections, pages and image urls', () => {
  it('maps a collection (plain-text description) and a page (body flattened)', () => {
    const c = mapCollection({
      id: '7',
      title: 'Men',
      handle: 'mens',
      description: '<b>x</b>',
      image: { src: 'https://cdn.example.com/c.png' },
      products_count: 3,
    });
    expect(c).toMatchObject({
      slug: 'mens',
      description: 'x',
      imageSrc: 'https://cdn.example.com/c.png',
      productsCount: 3,
    });
    expect(
      mapPage({ id: '8', title: 'About', handle: 'about-us', body_html: '<h2>Hi</h2>' })
    ).toMatchObject({ slug: 'about-us', text: 'Hi' });
  });
  it('marks the Shopify system collections so they never become categories', () => {
    expect(mapCollection({ id: '1', title: 'Home page', handle: 'frontpage' }).system).toBe(true);
    expect(mapCollection({ id: '2', title: 'Men', handle: 'mens' }).system).toBe(false);
  });
  it('safeImageUrl', () => {
    expect(safeImageUrl('  https://a.test/x.png ')).toBe('https://a.test/x.png');
    expect(safeImageUrl('ftp://a.test/x')).toBeNull();
    expect(safeImageUrl(null)).toBeNull();
  });
  it('safeImageUrl applies the importer rules: default port only, never our own hosts', () => {
    expect(safeImageUrl('https://cdn.example.com:443/x.png')).toBe('https://cdn.example.com/x.png');
    expect(safeImageUrl('https://cdn.example.com:8443/x.png')).toBeNull();
    expect(safeImageUrl('https://api.ebda.app/x.png')).toBeNull();
    expect(safeImageUrl('https://shop.myebda.com/x.png')).toBeNull();
    expect(safeImageUrl('https://user:pw@cdn.example.com/x.png')).toBeNull();
  });
});
