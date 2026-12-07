/**
 * The one way a Store assistant tool is declared (plan 4 Tasks B6 / C2 / E1-E5). A change tool is a few pure parts; this file owns the parts every
 * tool must get right so no tool can forget one:
 *   - the merchant's own RBAC + plan gate runs at PREVIEW time too (a merchant who may not do it never sees a card for it) and again at apply, through
 *     `runAsMerchant` (SL-STORE-2: the same chain the Merchant MCP write tools use; audit row "user X via assistant", fail closed);
 *   - the etag is a hash of the CURRENT state of the targets, read at preview and again at apply, so a change made by hand in between re-previews;
 *   - the store comes from `ctx.storeId` (the route's own, membership-checked store), never from tool arguments;
 *   - the inverse is built from the BEFORE values captured in the preview payload, and restores them through the same tool.
 * Policy, undo class and capability live next to the tool and are checked against the registry by tests/unit/assistant-tools-registry.test.ts.
 */
import { z, type ZodTypeAny } from 'zod/v3';
import {
  ToolForbidden,
  canonicalJson,
  sha256Hex,
  type InverseOp,
  type PreviewRow,
  type RefCheck,
  type ToolSpec,
  type TurnCtx,
  type UndoClass,
} from '@ebda/shared/smart-layer';
import logger from '../../lib/logger';
import { readInStoreContext } from '../../lib/store-scoped-read';
import {
  MerchantForbidden,
  assertMerchantMay,
  runAsMerchant,
  type MerchantGate,
} from '../../mcp/run-as-merchant';
import { assertRecentLogin } from '../step-up';
import { parsePounds } from '../money';
import { subjectOf, subjectRow } from '../product-subject';
import { productById } from '../product-lookup';

// ---- one declaration -> the zod schema and the JSON schema the model sees --------------------------------------------------------------------
type Field = { z: ZodTypeAny; js: Record<string, unknown> };
const strip = (d: string | undefined) => (d ? { description: d } : {});
export const f = {
  str: (description?: string, o: { max?: number; min?: number } = {}): Field => ({
    z: z
      .string()
      .trim()
      .min(o.min ?? 1)
      .max(o.max ?? 500),
    js: { type: 'string', maxLength: o.max ?? 500, ...strip(description) },
  }),
  /** A string that may be set to empty (clears the value). */
  text: (description?: string, o: { max?: number } = {}): Field => ({
    z: z
      .string()
      .trim()
      .max(o.max ?? 5000),
    js: { type: 'string', maxLength: o.max ?? 5000, ...strip(description) },
  }),
  id: (description?: string): Field => ({
    z: z.string().trim().min(1).max(64),
    js: { type: 'string', maxLength: 64, ...strip(description) },
  }),
  int: (description?: string, o: { min?: number; max?: number } = {}): Field => ({
    z: z
      .number()
      .int()
      .min(o.min ?? 0)
      .max(o.max ?? 1_000_000_000),
    js: {
      type: 'integer',
      minimum: o.min ?? 0,
      maximum: o.max ?? 1_000_000_000,
      ...strip(description),
    },
  }),
  num: (description?: string, o: { min?: number; max?: number } = {}): Field => ({
    z: z
      .number()
      .min(o.min ?? 0)
      .max(o.max ?? 1_000_000_000),
    js: {
      type: 'number',
      minimum: o.min ?? 0,
      maximum: o.max ?? 1_000_000_000,
      ...strip(description),
    },
  }),
  /** An amount the merchant typed in POUNDS: a number or text ("650", "٦٥٠", "650.50", "650 جنيه"), at most two decimals. Normalised to pounds (idempotent), never to piasters here. */
  pounds: (
    description?: string,
    o: { min?: number; max?: number; textOnly?: boolean } = {}
  ): Field => ({
    // textOnly: a JSON number from the model is refused, so nothing (a trailing zero, a separator) is lost before the parser. The tool's own
    // inverse then carries its amounts as text too (see `poundsText`).
    z: z
      .union([o.textOnly ? z.never() : z.number(), z.string().max(40)])
      .transform((v, ctx) => {
        const p = parsePounds(v);
        if (p === null) {
          ctx.addIssue({
            code: 'custom',
            message:
              'unclear amount: do not guess, ask the merchant to write it as plain Egyptian pounds (for example 650 or 650.50)',
          });
          return z.NEVER;
        }
        return p;
      })
      .pipe(
        z
          .number()
          .min(o.min ?? 0)
          .max(o.max ?? 1_000_000_000)
      ),
    // TEXT in the schema, on purpose: a `number` made the model convert what the merchant typed ("1.250", "650 الف") before our one parser saw it.
    js: {
      type: 'string',
      ...strip(
        `${description ?? 'An amount in EGP'}. Copy EXACTLY what the merchant typed (digits, separators and currency word as written); never convert, round or translate it. If it is unclear (1.250, 1,25, 650 الف, another currency sign), ask the merchant instead of calling the tool.`
      ),
    },
  }),
  bool: (description?: string): Field => ({
    z: z.boolean(),
    js: { type: 'boolean', ...strip(description) },
  }),
  enum: (values: [string, ...string[]], description?: string): Field => ({
    z: z.enum(values),
    js: { type: 'string', enum: values, ...strip(description) },
  }),
  list: (item: Field, o: { max?: number; min?: number; description?: string } = {}): Field => ({
    z: z
      .array(item.z)
      .min(o.min ?? 0)
      .max(o.max ?? 25),
    js: { type: 'array', items: item.js, maxItems: o.max ?? 25, ...strip(o.description) },
  }),
  obj: (shape: Record<string, Field>, required: string[] = [], description?: string): Field => ({
    z: z
      .object(
        Object.fromEntries(
          Object.entries(shape).map(([k, v]) => [k, required.includes(k) ? v.z : v.z.optional()])
        )
      )
      .strict(),
    js: {
      type: 'object',
      properties: Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, v.js])),
      required,
      additionalProperties: false,
      ...strip(description),
    },
  }),
  /** Marks a field optional-or-null-to-clear. */
  nullable: (x: Field): Field => ({ z: x.z.nullable(), js: { ...x.js, nullable: true } }),
};
export function shape<A = Record<string, unknown>>(
  fields: Record<string, Field>,
  required: string[] = []
): { args: z.ZodType<A>; jsonSchema: Record<string, unknown> } {
  const o = f.obj(fields, required);
  return { args: o.z as unknown as z.ZodType<A>, jsonSchema: o.js };
}

// ---- change tools ---------------------------------------------------------------------------------------------------------------------------
export type Described = {
  summary: { ar: string; en: string };
  rows: PreviewRow[];
  /** How many real items the change touches (computed from rows, never from model text). */
  affectedCount: number;
  /**
   * A change that writes values PER ITEM (a different price per product, one row per product) states how many items its card shows and how many it writes.
   * The preview is refused unless the two are equal: a confirm writes exactly what the card showed, so no tool may cut its list ("and 12 more").
   */
  items?: { shown: number; written: number };
  /** The BEFORE values the inverse restores. Anything the inverse needs lives here (it is hashed into the approval). */
  restore?: unknown;
  changesPrice?: boolean;
  touchesCheckout?: boolean;
  costCredits?: number;
};

type ChangeDef<A> = {
  name: string;
  capabilityId: string;
  description: string;
  schema: { args: z.ZodType<A>; jsonSchema: Record<string, unknown> };
  policy?: 'preview' | 'confirm';
  undo: UndoClass;
  money?: boolean;
  deletes?: boolean;
  messagesCustomers?: boolean;
  /** TEN-4: the tool's HTTP twin runs `requireRecentLogin` (or it moves money out / changes who has access): a stale or missing sign-in refuses at preview, confirm and apply. */
  stepUp?: true;
  /** The SAME permission/roles/feature the admin route demands. */
  gate: Pick<MerchantGate, 'permission' | 'roles' | 'feature'>;
  audit: { action: string; resourceType: string; resourceId?: (a: A) => string | undefined };
  refs?: (a: A) => RefCheck[];
  /** Current state of the targets. Depends on the target ids only (never on the new values) so the etag taken after apply equals the one an undo preview takes. */
  state: (ctx: TurnCtx, a: A) => Promise<unknown>;
  describe: (ctx: TurnCtx, a: A, state: unknown) => Described | Promise<Described>;
  /** The mutation: MUST call the same service method the admin route calls. */
  run: (ctx: TurnCtx, a: A, state: unknown) => Promise<unknown>;
  /** Restores `restore` through a tool (usually this one). `result` is what `run` returned (a create tool needs the new id). null = nothing to restore. */
  inverse?: (a: A, restore: unknown, result: unknown) => InverseOp | null;
  /** Text fields the tool shows masked on purpose (a shopper's number): never added in full by `completeCard`. Each one also needs an entry with a reason in the class test. */
  masked?: string[];
  /** Rows from other shoppers' text (a review, a customer note) are untrusted. */
  resultTrust?: ToolSpec['resultTrust'];
};

/** name -> the parts of a registered tool another tool needs: its argument schema and the etag of its targets. A create tool's undo is ANOTHER tool, so the etag stored after the create must be the one the inverse tool's own preview will compute. */
const registered = new Map<
  string,
  { args: ToolSpec['args']; etag: (ctx: TurnCtx, args: unknown) => Promise<string> }
>();

const etagOf = async (state: unknown): Promise<string> =>
  (await sha256Hex(canonicalJson(state ?? null))).slice(0, 32);
export const pair = (ar: string, en: string) => ({ ar, en });
export const row = (ar: string, en: string, before: unknown, after: unknown): PreviewRow => ({
  label: pair(ar, en),
  before,
  after,
});

const gates = new WeakMap<object, (ctx: TurnCtx) => Promise<void>>();
const stepUps = new WeakSet<object>();
/** True when the tool demands a recent interactive sign-in (the confirm / apply / undo routes check it before touching an approval). */
export const needsStepUp = (tool: ToolSpec): boolean => stepUps.has(tool);
/** The merchant's own RBAC + plan gate of a change tool, runnable without building a preview (the confirm route re-checks it so a role downgrade between preview and press is logged as `rejected:permission`). */
export const gateOf = (tool: ToolSpec): ((ctx: TurnCtx) => Promise<void>) | undefined =>
  gates.get(tool);

/** The "which product" row of a card, or the rows unchanged when the change names no single product (or the product cannot be read: the tool's own state read already refused that). */
async function withProductSubject<A>(
  ctx: TurnCtx,
  a: A,
  rows: PreviewRow[]
): Promise<PreviewRow[]> {
  const args = a as Record<string, unknown> | null;
  const id = args && typeof args.productId === 'string' ? args.productId : null;
  if (!id) return rows;
  try {
    const p = await readInStoreContext(ctx.storeId, () => productById(ctx.storeId, id));
    const vid = typeof args!.variantId === 'string' ? args!.variantId : null;
    // LAST in the list so a tool's own rows keep their place; the card shows it first (isSubject)
    return [...rows, subjectRow(subjectOf(p, vid))];
  } catch {
    return rows;
  }
}

/** ONE place that enforces "the card shows every value that is written": a tool that declares per-item rows must show as many items as it writes. */
function assertCardShowsEveryWrite(tool: string, x: Pick<Described, 'items'>): void {
  if (x.items && x.items.shown !== x.items.written)
    throw new Error(
      `CARD_HIDES_VALUES: ${tool} would write ${x.items.written} item(s) but its card shows ${x.items.shown}. Prepare smaller groups so every item is on the card.`
    );
}

/** Row labels of the text fields `completeCard` may have to add. A field without one shows its own name, and the class test then fails until it has a label. */
const FIELD_LABELS: Record<string, [string, string]> = {
  name: ['الاسم', 'Name'],
  nameAr: ['الاسم بالعربي', 'Arabic name'],
  title: ['العنوان', 'Title'],
  titleAr: ['العنوان بالعربي', 'Arabic title'],
  slug: ['الرابط', 'Link name'],
  description: ['الوصف', 'Description'],
  descriptionAr: ['الوصف بالعربي', 'Arabic description'],
  excerpt: ['الملخص', 'Summary text'],
  excerptAr: ['الملخص بالعربي', 'Arabic summary text'],
  content: ['النص', 'Text'],
  contentAr: ['النص بالعربي', 'Arabic text'],
  startsAt: ['يبدأ في', 'Starts at'],
  expiresAt: ['ينتهي في', 'Ends at'],
  expectedDate: ['تاريخ الوصول المتوقع', 'Expected date'],
  note: ['ملاحظة', 'Note'],
  notes: ['ملاحظات', 'Notes'],
  notesAr: ['ملاحظات بالعربي', 'Arabic notes'],
  reason: ['السبب', 'Reason'],
  contactName: ['اسم المسؤول', 'Contact name'],
  carrierName: ['شركة الشحن', 'Delivery company'],
  address: ['العنوان', 'Address'],
  phone: ['رقم الموبايل', 'Phone number'],
};
type JsonSchema = {
  type?: string;
  enum?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
};
const PRODUCT_KEYS = /^(product|scopeProduct|crossSellProduct|upsellProduct)Ids?$/;

/** What the card says in one language: the summary and the AFTER side of each row (before = what is there now, so it does not count as "this is what I will write"). */
const cardText = (x: Pick<Described, 'summary' | 'rows'>, lang: 'ar' | 'en'): string => {
  const out: string[] = [x.summary[lang]];
  const add = (v: unknown): void => {
    if (v === null || v === undefined) return;
    if (typeof v !== 'object') {
      out.push(String(v));
      return;
    }
    const o = v as Record<string, unknown>;
    if (Object.keys(o).sort().join() === 'ar,en') add(o[lang]);
    else Object.values(o).forEach(add);
  };
  for (const r of x.rows) add(r.after);
  return out.join('\n').toLowerCase();
};

/**
 * ONE place that keeps "the card shows every value that is written", from the ARGUMENTS and the rows, not from what a tool says about itself: free text (dates
 * included) that is not on the card in both languages gets its own row, in full, and a product or variant inside a list is named. A product that cannot be named
 * refuses the card. Numbers, yes/no and choices are the tool's own rows; workers-do/assistant-card-shows-every-value.test.ts proves those for every tool.
 */
async function completeCard(
  ctx: TurnCtx,
  schema: JsonSchema,
  args: unknown,
  x: Described,
  masked: string[]
): Promise<PreviewRow[]> {
  const extra: PreviewRow[] = [];
  const text = { ar: cardText(x, 'ar'), en: cardText(x, 'en') };
  const onCard = (v: string): boolean => {
    const t = v.toLowerCase();
    // a very short text ("a") is inside any sentence: it counts only as a value of its own
    const has = (s: string) => (t.length < 4 ? s.split('\n').includes(t) : s.includes(t));
    return has(text.ar) && has(text.en);
  };
  const products = new Map<string, Promise<Record<string, unknown>>>();
  const product = (id: string): Promise<Record<string, unknown>> => {
    if (!products.has(id))
      products.set(
        id,
        readInStoreContext(ctx.storeId, () => productById(ctx.storeId, id))
      );
    return products.get(id)!;
  };
  const nameProduct = async (id: string, variantId: unknown, quantity: unknown): Promise<void> => {
    const s = subjectOf(await product(id), typeof variantId === 'string' ? variantId : null);
    if (!s.name || (typeof variantId === 'string' && !s.variant?.title))
      throw new Error('CARD_HIDES_VALUES: a product or option of this change cannot be named.');
    const named = text.en.includes(s.name.toLowerCase()) || onCard(s.nameAr ?? s.name);
    if (named && (!s.variant || onCard(s.variant.title))) return;
    const tail = `${s.variant ? ` · ${s.variant.title}` : ''}${typeof quantity === 'number' ? ` × ${quantity}` : ''}`;
    extra.push(
      row('المنتج', 'Product', null, pair(`${s.nameAr ?? s.name}${tail}`, `${s.name}${tail}`))
    );
  };
  const walk = async (js: JsonSchema | undefined, v: unknown, key: string, top: boolean) => {
    if (v === null || v === undefined) return;
    if (Array.isArray(v)) {
      for (const item of v) await walk(js?.items, item, key, false);
      return;
    }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>;
      // the single product of a change has its own row already (withProductSubject)
      if (!top && typeof o.productId === 'string')
        await nameProduct(o.productId, o.variantId, o.quantity ?? o.qty);
      for (const [k, inner] of Object.entries(o))
        if (k !== 'productId' && k !== 'variantId')
          await walk(js?.properties?.[k], inner, k, false);
      return;
    }
    if (typeof v !== 'string' || !v || js?.enum || masked.includes(key)) return;
    if (PRODUCT_KEYS.test(key)) return nameProduct(v, null, undefined);
    if (/Ids?$/.test(key)) return; // the record a change is about: its tool reads and names it
    const day = /^\d{4}-\d\d-\d\d/.exec(v)?.[0];
    if (onCard(day ?? v)) return;
    const [ar, en] = FIELD_LABELS[key] ?? [key, key];
    extra.push(row(ar, en, null, v));
  };
  await walk(schema, args, '', true);
  return extra;
}

export function change<A>(d: ChangeDef<A>): ToolSpec {
  const gate = (ctx: TurnCtx) => ({
    ...d.gate,
    storeId: ctx.storeId,
    userId: ctx.userId,
    role: ctx.role,
    tool: d.name,
  });
  const readState = (ctx: TurnCtx, a: A) => readInStoreContext(ctx.storeId, () => d.state(ctx, a));
  const spec: ToolSpec<A> = {
    name: d.name,
    capabilityId: d.capabilityId,
    description: d.description,
    args: d.schema.args,
    jsonSchema: d.schema.jsonSchema,
    policy: d.policy ?? 'preview',
    undo: d.undo,
    ...(d.money ? { money: true } : {}),
    ...(d.deletes ? { deletes: true } : {}),
    ...(d.messagesCustomers ? { messagesCustomers: true } : {}),
    resultTrust: d.resultTrust ?? 'store-data',
    ...(d.refs ? { refs: d.refs } : {}),
    async preview(ctx, a) {
      await assertMerchantMay(gate(ctx)); // a merchant who may not do this never gets a card for it
      if (d.stepUp) assertRecentLogin(ctx);
      const st = await readState(ctx, a);
      const x = await d.describe(ctx, a, st);
      assertCardShowsEveryWrite(d.name, x);
      // An undo that cannot pass its own tool's validation is a card that lies ("you can undo this"): refuse it now. (A create tool's inverse needs the new id, so
      // it can only be checked after the apply; the engine-level round-trip tests cover those.)
      let inv: InverseOp | null = null;
      try {
        inv = d.inverse?.(a, x.restore ?? null, undefined) ?? null;
      } catch {
        inv = null;
      }
      if (inv && inv.tool === d.name && !d.schema.args.safeParse(inv.args).success)
        throw new Error(
          `${d.name}: the undo of this change does not pass its own validation (restore ${JSON.stringify(x.restore)})`
        );
      // A change that targets ONE product says which one (name, photo, price now, variant) in a row every card shows at the top.
      const rows = await withProductSubject(ctx, a, [
        ...x.rows,
        ...(await completeCard(ctx, d.schema.jsonSchema as JsonSchema, a, x, d.masked ?? [])),
      ]);
      return {
        summary: x.summary,
        rows,
        affectedCount: x.affectedCount,
        etag: await etagOf(st),
        payload: { args: a, restore: x.restore ?? null },
        ...(x.changesPrice ? { changesPrice: true } : {}),
        ...(x.touchesCheckout ? { touchesCheckout: true } : {}),
        ...(x.costCredits !== undefined ? { costCredits: x.costCredits } : {}),
      };
    },
    async apply(ctx, a, draft) {
      if (d.stepUp) assertRecentLogin(ctx); // defence in depth: the routes check first, but nothing may reach the service on a stale sign-in
      try {
        const result = await runAsMerchant(
          {
            ...gate(ctx),
            actor: 'assistant',
            audit: {
              action: d.audit.action,
              resourceType: d.audit.resourceType,
              resourceId: d.audit.resourceId?.(a),
            },
            details: { via: 'assistant', conversationId: ctx.conversationId },
          },
          async () => d.run(ctx, a, await d.state(ctx, a))
        );
        // etagAfter is what the UNDO's preview will compute: for a same-tool inverse the targets' state; for a create tool whose inverse is another tool, that tool's state on the created id.
        // The change is WRITTEN at this point. A read that fails now must not report "failed": the card would open again and a second press would create it twice.
        // Without the read there is no proof that nothing changed since, so the undo of this one change is refused as stale.
        let etagAfter = 'unread';
        try {
          const inv =
            d.inverse?.(a, (draft.payload as { restore: unknown }).restore, result) ?? null;
          const other = inv && inv.tool !== d.name ? registered.get(inv.tool) : undefined;
          if (other) {
            const parsed = other.args.safeParse(inv!.args);
            etagAfter = await other.etag(ctx, parsed.success ? parsed.data : inv!.args);
          } else etagAfter = await etagOf(await readState(ctx, a));
        } catch (err) {
          logger.warn({ err, tool: d.name }, 'assistant change written, the read after it failed');
        }
        return { ok: true, etagAfter, result };
      } catch (err) {
        if (err instanceof MerchantForbidden) throw new ToolForbidden();
        throw err;
      }
    },
    ...(d.inverse
      ? {
          inverse: (_ctx, a, draft, applied) =>
            d.inverse!(a, (draft.payload as { restore: unknown }).restore, applied.result),
        }
      : {}),
  };
  gates.set(spec, ctx => assertMerchantMay(gate(ctx)));
  if (d.stepUp) stepUps.add(spec);
  registered.set(d.name, {
    args: d.schema.args as ToolSpec['args'],
    etag: async (ctx, args) => etagOf(await readState(ctx, args as A)),
  });
  return spec as unknown as ToolSpec;
}

/** Builds a compact money string for a card row (piasters -> EGP, plain). */
export const egp = (minor: number | null | undefined): string | null =>
  minor === null || minor === undefined ? null : String(Math.round(minor) / 100);
/** Picks the keys of `src` named in `keys` (the BEFORE values of exactly the fields a change touches). */
export function pick<T extends Record<string, unknown>>(
  src: T | null | undefined,
  keys: string[]
): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const k of keys) o[k] = src?.[k] ?? null;
  return o;
}
/** Rows for every key of `after`, before taken from `before`. */
export function diffRows(
  labels: Record<string, [string, string]>,
  before: Record<string, unknown>,
  after: Record<string, unknown>
): PreviewRow[] {
  return Object.keys(after).map(k =>
    row(labels[k]?.[0] ?? k, labels[k]?.[1] ?? k, before[k] ?? null, after[k])
  );
}
