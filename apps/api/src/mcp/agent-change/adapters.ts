import { ProductService } from '../../services/product.service';
import { OrderService } from '../../services/order.service';
import { CouponService } from '../../services/coupon.service';
import { ReturnService } from '../../services/return.service';
import { InventoryService } from '../../services/inventory.service';
import { refundOfMethod } from '../../lib/refund-methods';
import type { InventoryChangeType } from '@ebda/database';
import type { WriteToolContext } from '../merchant-write';
import {
  couponReasons,
  priceReasons,
  type CouponFacts,
  type Reason,
  PRODUCT_DERIVED_PRICE_KEYS,
  PRODUCT_PRICE_KEYS,
} from './risk';
import type { AgentApprovalSettings } from './settings';

/**
 * One adapter per merchant-MCP write tool: reads the REAL current values of exactly the fields a call touches (from the store, inside its
 * tenant scope), says what they become, which risk reasons apply, and how to undo it. The engine (engine.ts) decides instant / pending / undo
 * from this and nothing the assistant wrote. A tool with no adapter is treated as pending-only with no values (fail closed).
 */

/** What the engine does with a tool, before any risk rule: apply now and keep an undo, apply now with no undo, or always wait for approval. */
export type ChangeClass = 'instant_undo' | 'instant_no_undo' | 'pending';

// pq-allow(unused-export): a test seam, tests/unit/agent-change-guard.test.ts binds this table to the real write-tool list
export const CHANGE_CLASS: Readonly<Record<string, ChangeClass>> = {
  admin_update_product: 'instant_undo',
  admin_create_product: 'instant_undo',
  admin_set_inventory: 'instant_undo',
  admin_adjust_inventory: 'instant_undo',
  admin_create_coupon: 'instant_undo',
  admin_update_coupon: 'instant_undo',
  admin_toggle_coupon: 'instant_undo',
  // Customers may already have been told; there is no honest way back.
  admin_update_order_status: 'instant_no_undo',
  admin_mark_return_received: 'instant_no_undo',
  // Delete, cancel, refund and return decisions always wait for the merchant.
  admin_delete_product: 'pending',
  admin_delete_coupon: 'pending',
  admin_cancel_order: 'pending',
  admin_complete_return: 'pending',
  admin_approve_return: 'pending',
  admin_reject_return: 'pending',
};

/** How a change is put back. Opaque to everything except `applyInverse` / `readLive` below. */
type InverseSpec =
  | { kind: 'product_fields'; productId: string; restore: Record<string, unknown> }
  | { kind: 'stock_delta'; productId: string; delta: number }
  | { kind: 'coupon_fields'; couponId: string; restore: Record<string, unknown> }
  | { kind: 'coupon_deactivate'; couponId: string }
  | { kind: 'product_archive'; productId: string };

export interface FieldChange {
  before: unknown;
  after: unknown;
}

interface PlanEnv {
  settings: AgentApprovalSettings;
  /** The price the merchant last set by hand on product `productId` in the rolling window, or its window-start price (assistant changes never move it); `live` is the current price. */
  priceReference: (productId: string, key: string, live: number) => number;
  /** false when the window's journal read was cut at its row cap (the oldest changes may be missing, so the reference may be wrong). */
  windowComplete: boolean;
}

export interface Plan {
  label: string;
  /** Present for a change to one product: feeds the rolling price window and the many-products counter. */
  productId?: string;
  fields: Record<string, FieldChange>;
  reasons: Reason[];
  /** Counts toward "many product changes in an hour". */
  productChange: boolean;
  /** Why there is no undo (shown to the merchant and the assistant). */
  undoNote?: string;
  /** Built AFTER the run (a create needs the new id; a stock change needs the real delta). null = nothing to undo. */
  inverse: (result: Record<string, unknown>, ctx: WriteToolContext) => Promise<InverseSpec | null>;
}

type Row = Record<string, unknown>;

/**
 * The zod-parsed arguments of the guarded write tools (admin-write.tools.ts). Each adapter reads the fields of ITS tool;
 * an id its tool requires is read through `need`, so a missing one fails loudly instead of looking up "undefined".
 */
interface ToolArgs {
  readonly productId?: string;
  readonly couponId?: string;
  readonly orderId?: string;
  readonly returnId?: string;
  readonly adjustment?: { productId: string; type: string; quantity: number };
  readonly [field: string]: unknown;
}
const need = <T>(v: T | undefined, field: string): T => {
  if (v === undefined || v === null || v === '')
    throw new Error(`INVALID_ARGUMENT: ${field} is required`);
  return v;
};
/** Tool/service input names whose stored column is named differently (ProductService.update maps `isFeatured` to the `featured` column). */
const COLUMN_OF: Readonly<Record<string, string>> = { isFeatured: 'featured' };
const valueOf = (row: Row, key: string): unknown => {
  const v = row[COLUMN_OF[key] ?? key];
  return v === undefined ? null : v;
};
const pickKeys = (row: Row, keys: string[]): Record<string, unknown> =>
  Object.fromEntries(keys.map(k => [k, valueOf(row, k)]));
const defined = (o: Record<string, unknown>): string[] =>
  Object.keys(o).filter(k => o[k] !== undefined);

const noUndo = async (): Promise<null> => null;
const NO_UNDO_ORDER =
  'An order status change cannot be undone from here: the customer may already have been told.';

/** Product scalar columns an undo can restore with the value read before the change. */
// pq-allow(unused-export): a test seam, the guard classifies every product schema key against these lists
export const PRODUCT_UNDOABLE_KEYS = [
  'name',
  'nameAr',
  'description',
  'descriptionAr',
  'excerpt',
  'excerptAr',
  'price',
  'compareAtPrice',
  'costPrice',
  'sku',
  'barcode',
  'lowStockThreshold',
  'status',
  'isFeatured',
  'isNew',
  'isBestSeller',
  'badgeLabel',
  'badgeLabelAr',
  'leadTimeDays',
  'searchTerms',
  'metaTitle',
  'metaTitleAr',
  'metaDescription',
  'metaDescriptionAr',
  'metaDescriptionAeo',
  'metaDescriptionAeoAr',
  'moq',
  'audience',
  'namePlaceholder',
] as const;
/** Product keys that are judged but not restored automatically (stock goes through the inventory tools; the rest are structured or relational). */
// pq-allow(unused-export): a test seam, the guard classifies every product schema key against these lists
export const PRODUCT_OTHER_KEYS = [
  'inventory',
  // the stock the merchant saw, sent with a checked stock change; not a stored column
  'expectedInventory',
  'slug',
  'facts',
  'personalisation',
  'sizeChartId',
  'categories',
  'images',
  'image',
  'nameEn',
  'sourceLang',
  ...PRODUCT_DERIVED_PRICE_KEYS,
] as const;
const COMPLEX_KEYS = new Set<string>(['categories', 'images', 'image', 'facts', 'personalisation']);

const COUPON_RESTORABLE = [
  'code',
  'name',
  'nameAr',
  'description',
  'descriptionAr',
  'type',
  'value',
  'minOrderAmount',
  'maxDiscount',
  'usageLimit',
  'usageLimitPerUser',
  'isActive',
  'startsAt',
  'expiresAt',
  'customerGroupId',
  'firstOrderOnly',
  'minQuantity',
  'scopeProductIds',
  'scopeCategoryIds',
];
/**
 * Coupon keys that cannot widen a discount: wording only. EVERY other key is risky (an allow-list, so a new coupon field is judged by
 * default): maxDiscount, minOrderAmount, usageLimitPerUser, startsAt, scope, group, first-order and quantity rules all change who gets
 * how much, and none of them is visible to `couponReasons`, which judges type, value, end date, use limit and active only.
 */
// pq-allow(unused-export): a test seam, tests/unit/agent-change-adapters-review.test.ts walks every coupon key
export const COUPON_SAFE_KEYS: readonly string[] = [
  'name',
  'nameAr',
  'description',
  'descriptionAr',
];
/** The keys `couponReasons` itself judges from the merged state. */
const COUPON_JUDGED_KEYS: readonly string[] = [
  'type',
  'value',
  'expiresAt',
  'usageLimit',
  'isActive',
];

/** The terms of a coupon that decide how much it takes off and for whom: what the merchant must SEE before one goes live. */
const COUPON_TERM_KEYS = [
  'type',
  'value',
  'maxDiscount',
  'minOrderAmount',
  'usageLimit',
  'expiresAt',
  'scopeProductIds',
  'scopeCategoryIds',
] as const;

/**
 * Puts the coupon's LIVE terms on the card (before = after = the live value) for the keys the change does not already show. They are
 * fields, so they are both displayed and covered by the view hash: a term changed after the merchant opened the card makes approve answer
 * CHANGED_SINCE_REQUEST. A fixed coupon's `value` is money, and the card formats it as money only when `type` is on it.
 */
function addCouponTerms(
  fields: Record<string, FieldChange>,
  cur: Row,
  keys: readonly string[] = COUPON_TERM_KEYS
): void {
  for (const k of keys)
    if (!(k in fields)) fields[k] = { before: cur[k] ?? null, after: cur[k] ?? null };
}

const asCouponFacts = (c: Row): CouponFacts => ({
  type: String(c.type),
  value: Number(c.value),
  isActive: c.isActive !== false,
  expiresAt: (c.expiresAt as Date | string | null | undefined) ?? null,
  usageLimit: (c.usageLimit as number | null | undefined) ?? null,
});

const productOf = (ctx: WriteToolContext, id: string) =>
  ctx.inStore(() => ProductService.getById(ctx.store.id, id)) as Promise<Row>;
const couponOf = (ctx: WriteToolContext, id: string) =>
  ctx.inStore(() => CouponService.getById(ctx.store.id, id)) as Promise<Row>;

/** The live values of the fields an undo would touch (and that the engine compared after the change), read from the store. */
export async function readLive(
  inv: InverseSpec,
  ctx: WriteToolContext
): Promise<Record<string, unknown>> {
  switch (inv.kind) {
    case 'product_fields':
      return pickKeys(await productOf(ctx, inv.productId), Object.keys(inv.restore));
    case 'product_archive':
      return pickKeys(await productOf(ctx, inv.productId), ['status']);
    case 'coupon_fields':
      return pickKeys(await couponOf(ctx, inv.couponId), Object.keys(inv.restore));
    case 'coupon_deactivate':
      return pickKeys(await couponOf(ctx, inv.couponId), ['isActive']);
    case 'stock_delta':
      return {}; // sales and restocks since are expected; undo moves by the opposite DELTA, never to the old count
  }
}

const reviveDates = (restore: Record<string, unknown>): Record<string, unknown> => {
  const out = { ...restore };
  for (const k of ['startsAt', 'expiresAt'])
    if (typeof out[k] === 'string') out[k] = new Date(out[k] as string);
  return out;
};

/** Performs the inverse through the same services the tools use. */
export async function applyInverse(inv: InverseSpec, ctx: WriteToolContext): Promise<void> {
  const id = ctx.store.id;
  switch (inv.kind) {
    case 'product_fields':
      await ctx.inStore(() => ProductService.update(id, inv.productId, inv.restore as never));
      return;
    case 'product_archive':
      await ctx.inStore(() => ProductService.update(id, inv.productId, { status: 'archived' }));
      return;
    case 'coupon_fields':
      await ctx.inStore(() =>
        CouponService.update(id, inv.couponId, reviveDates(inv.restore) as never)
      );
      return;
    case 'coupon_deactivate':
      await ctx.inStore(() => CouponService.update(id, inv.couponId, { isActive: false }));
      return;
    case 'stock_delta':
      await ctx.inStore(() =>
        InventoryService.adjustInventory(
          id,
          {
            productId: inv.productId,
            quantity: inv.delta,
            type: 'adjustment' as InventoryChangeType,
            reason: 'Undo of an assistant change',
          },
          ctx.auth.userId
        )
      );
      return;
  }
}

type Adapter = (
  ctx: WriteToolContext,
  args: ToolArgs,
  env: PlanEnv
) => Promise<Omit<Plan, 'reasons'> & { reasons?: Reason[] }>;

const stockOf = (p: Row): number => (typeof p.inventory === 'number' ? p.inventory : 0);

const ADAPTERS: Record<string, Adapter> = {
  admin_update_product: async (ctx, a, env) => {
    const changes = (a.changes ?? {}) as Record<string, unknown>;
    const keys = defined(changes);
    const p = await productOf(ctx, need(a.productId, 'productId'));
    const fields: Record<string, FieldChange> = {};
    for (const k of keys)
      fields[k] = {
        before: COMPLEX_KEYS.has(k) ? '(structured)' : valueOf(p, k),
        after: COMPLEX_KEYS.has(k) ? '(structured)' : changes[k],
      };
    const reasons = priceReasons({
      changes,
      current: pickKeys(p, [...PRODUCT_PRICE_KEYS]) as Record<string, number | null>,
      reference: Object.fromEntries(
        PRODUCT_PRICE_KEYS.map(k => {
          const live = p[k];
          return [
            k,
            typeof live === 'number' ? env.priceReference(String(a.productId), k, live) : undefined,
          ];
        })
      ),
      s: env.settings,
      windowComplete: env.windowComplete,
    });
    if (keys.includes('inventory')) reasons.push('stock_via_update');
    const undoable =
      keys.length > 0 && keys.every(k => (PRODUCT_UNDOABLE_KEYS as readonly string[]).includes(k));
    const restore = pickKeys(p, keys);
    // A name change also rewrites the placeholder flag; restore it with the pair.
    if ('name' in restore || 'nameAr' in restore) {
      restore.name = p.name ?? null;
      restore.nameAr = p.nameAr ?? null;
      if ('namePlaceholder' in p) restore.namePlaceholder = p.namePlaceholder;
    }
    return {
      label: String(p.name ?? a.productId),
      productId: String(a.productId),
      fields,
      reasons,
      productChange: true,
      ...(undoable
        ? {
            inverse: async () => ({
              kind: 'product_fields' as const,
              productId: String(a.productId),
              restore,
            }),
          }
        : {
            undoNote:
              'This change touches fields that cannot be restored automatically. Change them back by hand if needed.',
            inverse: noUndo,
          }),
    };
  },

  admin_create_product: async (_ctx, a, env) => {
    const prod = (a.product ?? {}) as Record<string, unknown>;
    const fields: Record<string, FieldChange> = {};
    for (const k of ['name', 'nameAr', 'price', 'compareAtPrice', 'status', 'sku'])
      if (prod[k] !== undefined) fields[k] = { before: null, after: prod[k] };
    return {
      label: String(prod.name ?? prod.nameAr ?? 'New product'),
      fields,
      reasons: priceReasons({ changes: prod, current: {}, reference: {}, s: env.settings }),
      productChange: true,
      inverse: async result =>
        typeof result.productId === 'string'
          ? { kind: 'product_archive' as const, productId: result.productId }
          : null,
    };
  },

  admin_set_inventory: async (ctx, a) => {
    const p = await productOf(ctx, need(a.productId, 'productId'));
    return {
      label: String(p.name ?? a.productId),
      productId: String(a.productId),
      fields: { inventory: { before: stockOf(p), after: a.quantity } },
      productChange: true,
      inverse: stockInverse(String(a.productId)),
    };
  },

  admin_adjust_inventory: async (ctx, a) => {
    const adj = need(a.adjustment, 'adjustment');
    const id = String(adj.productId);
    const p = await productOf(ctx, id);
    return {
      label: String(p.name ?? id),
      productId: id,
      fields: {
        inventory: {
          before: stockOf(p),
          after: `${stockOf(p)} (${adj.type} ${adj.quantity})`,
        },
      },
      productChange: true,
      inverse: stockInverse(id),
    };
  },

  admin_create_coupon: async (_ctx, a, env) => {
    const c = (a.coupon ?? {}) as Row;
    const facts = asCouponFacts({ ...c, isActive: c.isActive ?? true });
    const fields: Record<string, FieldChange> = {};
    for (const k of ['code', 'type', 'value', 'isActive', 'expiresAt', 'usageLimit'])
      fields[k] = { before: null, after: k === 'isActive' ? facts.isActive : (c[k] ?? null) };
    return {
      label: String(c.code ?? 'New coupon'),
      fields,
      reasons: couponReasons(facts, env.settings),
      productChange: false,
      inverse: async result =>
        typeof result.couponId === 'string'
          ? { kind: 'coupon_deactivate' as const, couponId: result.couponId }
          : null,
    };
  },

  admin_update_coupon: async (ctx, a, env) => {
    const changes = (a.changes ?? {}) as Record<string, unknown>;
    const keys = defined(changes);
    const cur = await couponOf(ctx, need(a.couponId, 'couponId'));
    const fields: Record<string, FieldChange> = {};
    for (const k of keys) fields[k] = { before: cur[k] ?? null, after: changes[k] };
    // Switching a coupon ON shows everything it will give away; a value change shows the type that says whether it is money or a percent.
    if (changes.isActive === true) addCouponTerms(fields, cur);
    else if (keys.includes('value')) addCouponTerms(fields, cur, ['type']);
    const merged = asCouponFacts({ ...cur, ...Object.fromEntries(keys.map(k => [k, changes[k]])) });
    // Switching a coupon OFF cannot widen anything; every other non-wording key is risky whether the coupon is on or off now (a widening
    // made while it is off would be waiting for a harmless-looking reactivation).
    const deactivating = changes.isActive === false;
    const risky = keys.filter(
      k => !COUPON_SAFE_KEYS.includes(k) && !(k === 'isActive' && deactivating)
    );
    const reactivating = changes.isActive === true && cur.isActive === false;
    const restorable = keys.length > 0 && keys.every(k => COUPON_RESTORABLE.includes(k));
    const reasons = new Set<Reason>();
    // judged as if live: the state it WILL have once anyone switches it on
    if (risky.length)
      for (const r of couponReasons({ ...merged, isActive: true }, env.settings)) reasons.add(r);
    // A key `couponReasons` cannot see (a cap, a minimum, a per-customer limit, a scope...) may widen the discount: it waits.
    if (risky.some(k => !COUPON_JUDGED_KEYS.includes(k))) reasons.add('coupon_large');
    // Reactivating a coupon is always the merchant's call: it puts every earlier setting back in force.
    if (reactivating) reasons.add('coupon_large');
    return {
      label: String(cur.code ?? a.couponId),
      fields,
      reasons: [...reasons],
      productChange: false,
      ...(restorable
        ? {
            inverse: async () => ({
              kind: 'coupon_fields' as const,
              couponId: String(a.couponId),
              restore: pickKeys(cur, keys),
            }),
          }
        : { undoNote: 'This change cannot be restored automatically.', inverse: noUndo }),
    };
  },

  admin_toggle_coupon: async (ctx, a, env) => {
    const cur = await couponOf(ctx, need(a.couponId, 'couponId'));
    const next = cur.isActive === false;
    const fields: Record<string, FieldChange> = {
      isActive: { before: cur.isActive !== false, after: next },
    };
    if (next) addCouponTerms(fields, cur);
    return {
      label: String(cur.code ?? a.couponId),
      fields,
      // reactivating is always the merchant's call (it puts every earlier setting back in force); switching off is harmless
      reasons: next
        ? [
            ...new Set<Reason>([
              'coupon_large',
              ...couponReasons(asCouponFacts({ ...cur, isActive: true }), env.settings),
            ]),
          ]
        : [],
      productChange: false,
      inverse: async () => ({
        kind: 'coupon_fields' as const,
        couponId: String(a.couponId),
        restore: { isActive: cur.isActive !== false },
      }),
    };
  },

  admin_update_order_status: async (ctx, a) => {
    const o = (await ctx.inStore(() =>
      OrderService.getById(ctx.store.id, need(a.orderId, 'orderId'))
    )) as Row;
    return {
      label: `#${o.orderNumber}`,
      fields: { status: { before: o.status, after: a.status } },
      productChange: false,
      undoNote: NO_UNDO_ORDER,
      inverse: noUndo,
    };
  },

  admin_mark_return_received: async (ctx, a) => {
    const r = (await ctx.inStore(() =>
      ReturnService.getById(ctx.store.id, need(a.returnId, 'returnId'))
    )) as Row;
    return {
      label: String(r.returnNumber ?? a.returnId),
      fields: { status: { before: r.status, after: 'received' } },
      productChange: false,
      undoNote: 'Recording that goods arrived cannot be undone from here.',
      inverse: noUndo,
    };
  },

  admin_delete_product: async (ctx, a) => {
    const p = await productOf(ctx, need(a.productId, 'productId'));
    return {
      label: String(p.name ?? a.productId),
      fields: {
        name: { before: p.name ?? null, after: '(deleted)' },
        sku: { before: p.sku ?? null, after: '(deleted)' },
        price: { before: p.price ?? null, after: '(deleted)' },
        status: { before: p.status ?? null, after: '(deleted)' },
      },
      reasons: ['delete'],
      productChange: false,
      undoNote: 'A deleted product cannot be undone from here.',
      inverse: noUndo,
    };
  },

  admin_delete_coupon: async (ctx, a) => {
    const c = await couponOf(ctx, need(a.couponId, 'couponId'));
    return {
      label: String(c.code ?? a.couponId),
      fields: {
        code: { before: c.code ?? null, after: '(deleted)' },
        type: { before: c.type ?? null, after: '(deleted)' },
        value: { before: c.value ?? null, after: '(deleted)' },
        isActive: { before: c.isActive !== false, after: '(deleted)' },
      },
      reasons: ['delete'],
      productChange: false,
      undoNote: 'A deleted coupon cannot be undone from here.',
      inverse: noUndo,
    };
  },

  admin_cancel_order: async (ctx, a) => {
    const o = (await ctx.inStore(() =>
      OrderService.getById(ctx.store.id, need(a.orderId, 'orderId'))
    )) as Row;
    return {
      label: `#${o.orderNumber}`,
      fields: {
        status: { before: o.status, after: 'cancelled' },
        total: { before: o.total ?? null, after: o.total ?? null },
        restoreInventory: { before: null, after: a.restoreInventory },
      },
      reasons: ['cancel'],
      productChange: false,
      undoNote: 'A cancelled order cannot be undone from here.',
      inverse: noUndo,
    };
  },

  admin_complete_return: async (ctx, a) => {
    const r = (await ctx.inStore(() =>
      ReturnService.getById(ctx.store.id, need(a.returnId, 'returnId'))
    )) as Row;
    // The merchant approves real money: show what this method pays back, from the same preview the return flow uses (never the assistant's words).
    const preview = (await ctx.inStore(() =>
      ReturnService.refundPreview(ctx.store.id, need(a.returnId, 'returnId'))
    )) as unknown as Parameters<typeof refundOfMethod>[0];
    const back = refundOfMethod(preview, String(a.refundMethod));
    return {
      label: String(r.returnNumber ?? a.returnId),
      fields: {
        status: { before: r.status, after: 'completed' },
        refundMethod: { before: null, after: a.refundMethod },
        // null = the original payment cannot take this method; the completion would be refused, so say so rather than show 0
        refundAmount: { before: null, after: back ? back.outside + back.wallet : null },
        ...(back && back.wallet > 0 ? { walletShare: { before: null, after: back.wallet } } : {}),
      },
      reasons: ['refund'],
      productChange: false,
      undoNote: 'A refund cannot be undone from here.',
      inverse: noUndo,
    };
  },

  admin_approve_return: async (ctx, a) => returnDecision(ctx, a, 'approved'),
  admin_reject_return: async (ctx, a) => returnDecision(ctx, a, 'rejected'),
};

async function returnDecision(ctx: WriteToolContext, a: ToolArgs, to: string) {
  const r = (await ctx.inStore(() =>
    ReturnService.getById(ctx.store.id, need(a.returnId, 'returnId'))
  )) as Row;
  return {
    label: String(r.returnNumber ?? a.returnId),
    fields: {
      status: { before: r.status, after: to },
      ...(a.reason ? { reason: { before: null, after: a.reason } } : {}),
    },
    reasons: ['return_decision'] as Reason[],
    productChange: false,
    undoNote: 'A decision on a return cannot be undone from here.',
    inverse: noUndo,
  };
}

/**
 * Stock is undone by the opposite of what THIS change moved, never by setting the old count back over later sales. The amount comes from the
 * tool's own history row (its previous and new stock, written in the same step as the change), not from a read after it: a sale between the
 * change and a read would land in the undo. No history row, no undo.
 */
function stockInverse(productId: string) {
  return async (result: Record<string, unknown>): Promise<InverseSpec | null> => {
    const h = ((result.result as Row | undefined)?.history ?? {}) as Row;
    if (typeof h.previousStock !== 'number' || typeof h.newStock !== 'number') return null;
    const delta = h.previousStock - h.newStock;
    return delta === 0 ? null : { kind: 'stock_delta', productId, delta };
  };
}

/** The engine's view of a tool: its class and a Plan from the live store. An unknown tool is pending-only with no values. */
export async function planFor(
  tool: string,
  ctx: WriteToolContext,
  args: unknown,
  env: PlanEnv
): Promise<{ cls: ChangeClass; plan: Plan }> {
  const cls = CHANGE_CLASS[tool] ?? 'pending';
  const adapter = ADAPTERS[tool];
  if (!adapter)
    return {
      cls: 'pending',
      plan: {
        label: tool,
        fields: {},
        reasons: ['delete'],
        productChange: false,
        undoNote: 'No automatic undo.',
        inverse: noUndo,
      },
    };
  const p = await adapter(ctx, args as ToolArgs, env); // the tool's own zod schema parsed them before the guard runs
  const forced: Reason[] = cls === 'pending' && !(p.reasons ?? []).length ? ['delete'] : [];
  return { cls, plan: { ...p, reasons: [...(p.reasons ?? []), ...forced] } };
}
