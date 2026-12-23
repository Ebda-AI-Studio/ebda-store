import { loadQRCode } from '../lib/lazy-modules';
import { ensureBarcodeShapesForHtml } from '../lib/barcode-shapes';
import { storeDb } from '../lib/repo-factory';
import {
  canHaveVariants,
  groupOrderLinesForDisplay,
  orderAddressLines,
  orderLineVariantTitle,
  renderBarcodeSvg,
  storefrontOrigin,
  variantUrl,
} from '@ebda/shared';
import { config } from '../config';
import { AppError } from '../middleware/error-handler';
import { escapeHtml } from './email-templates/_util';

/**
 * Ruling SLIP-SCAN-1: what a phone camera finds on a slip. The barcode is Code 128 of EXACTLY the printed order number, one QR
 * opens the order in the admin, and each item line has a small QR that opens that product on the store's own domain.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/packing-slip.test.ts
export const slipOrderUrl = (storeId: string, orderId: string): string =>
  `${config.adminUrl.replace(/\/+$/, '')}/stores/${encodeURIComponent(storeId)}/orders/${encodeURIComponent(orderId)}`;

// pq-allow(unused-export): test seam, imported by tests/unit/packing-slip.test.ts
export const slipProductUrl = (
  store: { slug: string; domain?: string | null },
  productSlug: string
): string =>
  `${storefrontOrigin({ slug: store.slug, domain: store.domain ?? null })}/products/${encodeURIComponent(productSlug)}`;

/** The shop's own media host: the only origin whose resized variants are looked for (a merchant-supplied URL is never fetched). */
const MEDIA_ORIGIN = 'https://media.ebda.app';
const THUMB_WIDTH = 480; // the smallest stored variant: a 36 px box at 2x print density needs 72
const THUMB_CHECK_MS = 2500;
const THUMB_CHECK_PARALLEL = 8;

/**
 * The picture for a slip's 36 px box: the order page's own first photo (by position), as the small stored variant when it
 * exists (a photo from before the variant backfill has none: the original shows instead of a broken image; the slip's frame
 * cannot run a fallback script). Never throws.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/packing-slip.test.ts
export async function thumbUrlFor(
  original: string,
  fetchFn: typeof fetch = fetch
): Promise<string> {
  try {
    const u = new URL(original);
    if (u.origin !== MEDIA_ORIGIN || !canHaveVariants(u.pathname)) return original;
    const small = variantUrl(original, THUMB_WIDTH);
    const res = await fetchFn(small, {
      method: 'HEAD',
      signal: AbortSignal.timeout(THUMB_CHECK_MS),
    });
    return res.ok ? small : original;
  } catch {
    return original;
  }
}

interface SlipAssets {
  orderQr: Map<string, string>; // order id -> svg
  productQr: Map<string, string>; // product url -> svg
  thumbs: Map<string, string>; // original photo url -> url to print
}

/** One QR as an inline SVG (its own viewBox: the slip CSS sizes it). */
const qrSvg = async (text: string): Promise<string> =>
  (
    await (await loadQRCode()).toString(text, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' })
  ).trim();

/** One print job is capped here (a browser print dialog chokes well before the API does). */
export const PACKING_SLIP_MAX_ORDERS = 100;

export type PackingSlipSize = 'a4' | 'label';

/** Width of the barcode row, CSS px: the exact order number is 231 modules with its quiet zones, so about 1.5 px a module (0.4 mm in print). */
const SLIP_BARCODE_PX: Record<PackingSlipSize, number> = { a4: 460, label: 340 };

const L = {
  en: {
    title: 'Packing slip',
    order: 'Order',
    date: 'Date',
    shipTo: 'Ship to',
    phone: 'Phone',
    item: 'Item',
    sku: 'SKU',
    qty: 'Qty',
    packed: 'Packed',
    items: 'Items',
    notes: 'Order notes',
    bundle: 'Bundle',
    openOrder: 'Scan to open the order',
  },
  ar: {
    title: 'قائمة التغليف',
    order: 'طلب رقم',
    date: 'التاريخ',
    shipTo: 'الشحن إلى',
    phone: 'التليفون',
    item: 'الصنف',
    sku: 'كود الصنف',
    qty: 'الكمية',
    packed: 'اتجهز',
    items: 'عدد القطع',
    notes: 'ملاحظات الطلب',
    bundle: 'باقة',
    openOrder: 'امسح لفتح الطلب',
  },
} as const;

const httpsUrl = (u: unknown): string | null =>
  typeof u === 'string' && /^https:\/\//i.test(u) ? u : null;

const CSS = (size: PackingSlipSize) => `
    @page { size: ${size === 'a4' ? 'A4' : '4in 6in'}; margin: ${size === 'a4' ? '12mm' : '4mm'}; }
    * { box-sizing: border-box; }
    html, body { margin: 0; background: #fff; color: #111; }
    body { font-family: system-ui, -apple-system, 'Segoe UI', Tahoma, Arial, sans-serif; font-size: ${size === 'a4' ? '13px' : '11px'}; line-height: 1.45; }
    .slip { padding: ${size === 'a4' ? '8px' : '2px'}; break-after: page; }
    .slip:last-child { break-after: auto; }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 12px; border-bottom: 2px solid #111; padding-bottom: 8px; }
    .logo { max-height: ${size === 'a4' ? '48px' : '32px'}; max-width: 40%; object-fit: contain; }
    .store { font-size: ${size === 'a4' ? '20px' : '15px'}; font-weight: 700; }
    .doc { font-size: 12px; text-transform: uppercase; letter-spacing: .08em; }
    .scan { display: flex; flex-direction: column; align-items: center; gap: 8px; margin: 10px 0 4px; }
    .scan .barcode { width: 100%; margin: 0; }
    .barcode { text-align: center; margin: 10px 0 4px; }
    .qr { text-align: center; flex: none; }
    .qr svg { display: block; width: ${size === 'a4' ? '72px' : '64px'}; height: ${size === 'a4' ? '72px' : '64px'}; }
    .qr-cap { font-size: 8px; color: #333; margin-top: 2px; max-width: 130px; }
    .qr-sm svg { display: block; width: 44px; height: 44px; margin-inline: auto; padding: 2px; background: #fff; }
    .barcode svg { width: 100%; max-width: ${SLIP_BARCODE_PX[size]}px; height: auto; color: #111; }
    /* SLIP-SCAN-1: the whole printed number is 211 Code 128 modules (+ quiet zone): a full-width row, never beside the QR. */
    .num { text-align: center; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 15px; letter-spacing: .12em; font-weight: 700; margin-bottom: 8px; }
    .meta { display: flex; gap: 16px; justify-content: space-between; margin: 8px 0; }
    .meta > div { flex: 1; }
    .label { font-size: 10px; text-transform: uppercase; letter-spacing: .08em; color: #333; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border-bottom: 1px solid #999; padding: 5px 4px; text-align: start; vertical-align: middle; }
    th { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; }
    td.n, th.n { text-align: center; width: 48px; }
    .thumb { width: 36px; height: 36px; object-fit: cover; border: 1px solid #999; display: block; }
    td.q, th.q { width: 52px; text-align: center; }
    .variant, .note-line { font-size: 11px; color: #222; }
    .tick { display: inline-block; width: 14px; height: 14px; border: 1.5px solid #111; vertical-align: middle; }
    .sub td { padding-inline-start: 18px; }
    .count { margin-top: 8px; font-size: 14px; }
    .notes { margin-top: 10px; border: 1px solid #111; padding: 6px 8px; white-space: pre-wrap; }
    .foot { margin-top: 12px; padding-top: 8px; border-top: 1px dashed #666; font-size: 11px; text-align: center; }
    @media print { html, body { background: #fff; } }`;

type SlipOrder = Awaited<ReturnType<typeof loadSlipOrders>>[number];

const SLIP_STORE_SELECT = {
  name: true,
  nameAr: true,
  logo: true,
  logoAr: true,
  timezone: true,
  settings: true,
  slug: true,
  domain: true,
} as const;

/**
 * The orders a packing slip prints, read through the store's backend (NEON-ZERO-1, Ruling NZ-A-3). `Store` is a platform row a
 * Durable Object cannot join, so it is attached after the order read with the select the Postgres join had.
 */
async function loadSlipOrders(storeId: string, ids: string[]) {
  const orders = await (
    await storeDb(storeId)
  ).order.findMany({
    where: { storeId, id: { in: ids }, deletedAt: null },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      orderNumber: true,
      locale: true,
      createdAt: true,
      customerNotes: true,
      shippingAddress: true,
      items: {
        select: {
          id: true,
          productName: true,
          variantName: true,
          variantNameAr: true,
          sku: true,
          quantity: true,
          personalisation: true,
          bundleGroupId: true,
          bundleName: true,
          bundleNameAr: true,
          // The order page shows the FIRST photo BY POSITION (order.service getById); without the order the slip showed another one.
          product: {
            select: {
              nameAr: true,
              slug: true,
              images: { take: 1, orderBy: { position: 'asc' }, select: { url: true } },
            },
          },
        },
      },
    },
  });
  if (orders.length === 0) return [];
  const store = await (
    await storeDb(storeId)
  ).store.findUnique({ where: { id: storeId }, select: SLIP_STORE_SELECT });
  // an order whose store row is gone cannot be printed (the join returned no row for it either)
  return store ? orders.map(o => ({ ...o, store })) : [];
}

function lineRow(
  order: SlipOrder,
  item: SlipOrder['items'][number],
  ar: boolean,
  sub: boolean,
  assets: SlipAssets
): string {
  const name = (ar && item.product?.nameAr) || item.productName;
  const variant = orderLineVariantTitle(item, ar);
  const photo = httpsUrl(item.product?.images?.[0]?.url);
  const thumb = photo ? (assets.thumbs.get(photo) ?? photo) : null;
  const productQr = item.product?.slug
    ? assets.productQr.get(slipProductUrl(order.store, item.product.slug))
    : undefined;
  return `<tr class="${sub ? 'sub' : 'line'}">
        <td>${thumb ? `<img class="thumb" src="${escapeHtml(thumb)}" width="36" height="36" alt="" />` : ''}</td>
        <td><strong>${escapeHtml(name)}</strong>${variant ? `<div class="variant"><bdi>${escapeHtml(variant)}</bdi></div>` : ''}${item.personalisation ? `<div class="note-line">&#9998; <bdi>${escapeHtml(item.personalisation)}</bdi></div>` : ''}</td>
        <td><bdi dir="ltr">${escapeHtml(item.sku ?? '')}</bdi></td>
        <td class="q">${productQr ? `<div class="qr-sm">${productQr}</div>` : ''}</td>
        <td class="n"><strong>${item.quantity}</strong></td>
        <td class="n"><span class="tick"></span></td>
      </tr>`;
}

function slipHtml(
  order: SlipOrder,
  ar: boolean,
  size: PackingSlipSize,
  assets: SlipAssets
): string {
  const t = ar ? L.ar : L.en;
  const store = order.store;
  const settings = (store.settings ?? {}) as Record<string, unknown>;
  const storeName = (ar && store.nameAr) || store.name;
  const logo = httpsUrl(ar && store.logoAr ? store.logoAr : store.logo);
  const addr = (order.shippingAddress ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const shipName = `${str(addr.firstName)} ${str(addr.lastName)}`.trim();
  const phone = str(addr.phone);
  const lines = orderAddressLines(addr, ar ? 'ar' : 'en');

  const shape =
    typeof settings.receiptBarcodeShape === 'string' ? settings.receiptBarcodeShape : 'plain';
  let barcode = '';
  if (shape !== 'off') {
    try {
      // SLIP-SCAN-1: the bars carry the printed number itself (`exact`), so a camera reads what is on the page.
      barcode = `<div class="barcode"><bdi dir="ltr">${renderBarcodeSvg({
        value: order.orderNumber,
        shape,
        exact: true,
        label: false,
        ink: '#111111',
        idSuffix: order.id,
        displayPx: SLIP_BARCODE_PX[size],
      })}</bdi></div>`;
    } catch {
      barcode = ''; // a number Code 128 cannot carry: the printed number stays
    }
  }
  // One QR opens this order in the admin. It prints even when the shop hides the barcode.
  const orderQr = assets.orderQr.get(order.id);
  const scan =
    barcode || orderQr
      ? `<div class="scan">${barcode}${orderQr ? `<div class="qr" data-qr="order"><div>${orderQr}</div><div class="qr-cap">${escapeHtml(t.openOrder)}</div></div>` : ''}</div>`
      : '';

  const rows = groupOrderLinesForDisplay(
    order.items as unknown as Array<Parameters<typeof groupOrderLinesForDisplay>[0][number]>
  );
  let count = 0;
  const body = rows
    .map(r => {
      if (r.kind === 'bundle') {
        const comps = (r.lines as unknown as SlipOrder['items']).map(i => {
          count += i.quantity;
          return lineRow(order, i, ar, true, assets);
        });
        return `<tr class="line"><td></td><td colspan="5"><strong>${escapeHtml(t.bundle)}: ${escapeHtml((ar && r.nameAr) || r.name)}</strong></td></tr>${comps.join('')}`;
      }
      count += r.item.quantity;
      return lineRow(order, r.item as unknown as SlipOrder['items'][number], ar, false, assets);
    })
    .join('');

  const date = new Intl.DateTimeFormat(ar ? 'ar-EG-u-nu-latn' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: store.timezone || 'Africa/Cairo',
  }).format(new Date(order.createdAt));
  const note = str(order.customerNotes);
  const footer = str(settings.packingSlipNote);

  return `<section class="slip" data-order="${escapeHtml(order.orderNumber)}">
    <div class="head">
      <div>${logo ? `<img class="logo" src="${escapeHtml(logo)}" alt="${escapeHtml(storeName)}" />` : ''}<div class="store">${escapeHtml(storeName)}</div></div>
      <div class="doc">${escapeHtml(t.title)}</div>
    </div>
    ${scan}
    <div class="num"><bdi dir="ltr">${escapeHtml(order.orderNumber)}</bdi></div>
    <div class="meta">
      <div><div class="label">${escapeHtml(t.shipTo)}</div>
        <div><strong>${escapeHtml(shipName)}</strong></div>
        ${lines.map(l => `<div>${escapeHtml(l)}</div>`).join('')}
        ${phone ? `<div>${escapeHtml(t.phone)}: <bdi dir="ltr">${escapeHtml(phone)}</bdi></div>` : ''}</div>
      <div><div class="label">${escapeHtml(t.date)}</div><div>${escapeHtml(date)}</div></div>
    </div>
    <table>
      <thead><tr><th></th><th>${escapeHtml(t.item)}</th><th>${escapeHtml(t.sku)}</th><th class="q"></th><th class="n">${escapeHtml(t.qty)}</th><th class="n">${escapeHtml(t.packed)}</th></tr></thead>
      <tbody>${body}</tbody>
    </table>
    <div class="count">${escapeHtml(t.items)}: <strong>${count}</strong></div>
    ${note ? `<div class="notes"><div class="label">${escapeHtml(t.notes)}</div>${escapeHtml(note)}</div>` : ''}
    ${footer ? `<div class="foot">${escapeHtml(footer)}</div>` : ''}
  </section>`;
}

/**
 * The codes and pictures of a print job, made once per distinct value: an order QR, a product QR per distinct product page, and
 * the small photo per distinct original. Each part fails alone (a missing QR or the original photo prints instead).
 */
async function slipAssets(storeId: string, orders: SlipOrder[]): Promise<SlipAssets> {
  const assets: SlipAssets = { orderQr: new Map(), productQr: new Map(), thumbs: new Map() };
  const productUrls = new Set<string>();
  const photos = new Set<string>();
  for (const o of orders) {
    for (const i of o.items) {
      if (i.product?.slug) productUrls.add(slipProductUrl(o.store, i.product.slug));
      const photo = httpsUrl(i.product?.images?.[0]?.url);
      if (photo) photos.add(photo);
    }
  }
  await Promise.all([
    ...orders.map(async o => {
      try {
        assets.orderQr.set(o.id, await qrSvg(slipOrderUrl(storeId, o.id)));
      } catch {
        // no QR on this slip; the barcode and the printed number remain
      }
    }),
    ...[...productUrls].map(async url => {
      try {
        assets.productQr.set(url, await qrSvg(url));
      } catch {
        // no QR on this line
      }
    }),
  ]);
  // the variant checks go out a few at a time: a 100-order print can hold hundreds of distinct photos
  const list = [...photos];
  for (let i = 0; i < list.length; i += THUMB_CHECK_PARALLEL) {
    await Promise.all(
      list.slice(i, i + THUMB_CHECK_PARALLEL).map(async p => {
        assets.thumbs.set(p, await thumbUrlFor(p));
      })
    );
  }
  return assets;
}

export class PackingSlipService {
  /** Same as `generate`, but also lists the requested ids that printed nothing (other store, deleted). */
  static async generateDetailed(
    storeId: string,
    orderIds: string[],
    opts: { size?: PackingSlipSize; locale?: string } = {}
  ): Promise<{ html: string; skippedIds: string[] }> {
    return PackingSlipService.build(storeId, orderIds, opts);
  }

  /**
   * Printable packing slip(s): one page per order, no prices or totals.
   * Tenant-scoped (`storeId` + the ids; other stores' ids print nothing),
   * capped at PACKING_SLIP_MAX_ORDERS. Must run inside the request's tenant
   * context like the invoice. The admin-only `notes` (internal) never print;
   * the customer's order note does.
   */
  static async generate(
    storeId: string,
    orderIds: string[],
    opts: { size?: PackingSlipSize; locale?: string } = {}
  ): Promise<string> {
    return (await PackingSlipService.build(storeId, orderIds, opts)).html;
  }

  private static async build(
    storeId: string,
    orderIds: string[],
    opts: { size?: PackingSlipSize; locale?: string }
  ): Promise<{ html: string; skippedIds: string[] }> {
    const ids = [...new Set(orderIds)];
    if (ids.length === 0) throw new AppError(400, 'NO_ORDERS', 'Select at least one order');
    if (ids.length > PACKING_SLIP_MAX_ORDERS) {
      throw new AppError(
        400,
        'TOO_MANY_ORDERS',
        `Print at most ${PACKING_SLIP_MAX_ORDERS} orders at a time`
      );
    }
    const orders = await loadSlipOrders(storeId, ids);
    if (orders.length === 0) throw new AppError(404, 'NOT_FOUND', 'Order not found');

    const size: PackingSlipSize = opts.size === 'label' ? 'label' : 'a4';
    const first = orders[0]!;
    const locale =
      opts.locale === 'ar' || opts.locale === 'en'
        ? opts.locale
        : first.locale === 'ar'
          ? 'ar'
          : 'en';
    const ar = locale === 'ar';
    const printed = new Set(orders.map(o => o.id));
    const assets = await slipAssets(storeId, orders);
    await ensureBarcodeShapesForHtml(
      (first.store.settings as Record<string, unknown> | null)?.receiptBarcodeShape
    );
    const html = `<!doctype html>
<html lang="${locale}" dir="${ar ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml((ar ? L.ar : L.en).title)}</title>
<style>${CSS(size)}</style>
</head>
<body>
${orders.map(o => slipHtml(o, ar, size, assets)).join('\n')}
</body>
</html>`;
    return { html, skippedIds: ids.filter(id => !printed.has(id)) };
  }
}
