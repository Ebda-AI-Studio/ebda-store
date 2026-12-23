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
import { nameOption, nameProducts, recordTexts, type Unclear } from '../target-identity';
import { WHEN_FORM, isDay, parseWhen, whenText } from '../when';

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
  /** A moment, in the one accepted form (../when.ts). The tool gets it in UTC; any other form is refused with the reason. */
  when: (description: string): Field => ({
    z: z
      .string()
      .trim()
      .max(40)
      .transform((v, ctx) => {
        const r = parseWhen(v);
        if ('iso' in r) return r.iso;
        ctx.addIssue({ code: 'custom', message: r.why });
        return z.NEVER;
      }),
    js: { type: 'string', maxLength: 40, description: `${description}. ${WHEN_FORM}` },
  }),
  /** A calendar day. */
  day: (description: string): Field => ({
    z: z.string().trim().refine(isDay, 'not a real day: write it as YYYY-MM-DD'),
    js: { type: 'string', maxLength: 10, description: `${description}, YYYY-MM-DD.` },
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
  audit: {
    action: string;
    resourceType: string;
    resourceId?: (a: A) => string | undefined;
    /** Extra facts for the audit row (an order tool names the status it moves the order to, so the timeline can name who did it). */
    details?: (a: A) => Record<string, unknown>;
  };
  refs?: (a: A) => RefCheck[];
  /** Current state of the targets. Depends on the target ids only (never on the new values) so the etag taken after apply equals the one an undo preview takes. */
  state: (ctx: TurnCtx, a: A) => Promise<unknown>;
  describe: (ctx: TurnCtx, a: A, state: unknown) => Described | Promise<Described>;
  /** The mutation: MUST call the same service method the admin route calls. */
  run: (
    ctx: TurnCtx,
    a: A,
    state: unknown,
    /** The audit row's `details` bag: a tool may add a fact the run itself learned (the "completed" row reads it after the run). */
    audit?: Record<string, unknown>
  ) => Promise<unknown>;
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

const requirements = new WeakMap<object, ChangeDef<unknown>['gate']>();
/** The role / permission / plan feature a change tool declares (tests/unit/assistant-proven-changes.test.ts compares it with the admin route). */
// pq-allow(unused-export): imported by tests/unit/assistant-proven-changes.test.ts
export const requirementOf = (tool: ToolSpec) => requirements.get(tool);
const gates = new WeakMap<object, (ctx: TurnCtx) => Promise<void>>();
const stepUps = new WeakSet<object>();
/** True when the tool demands a recent interactive sign-in (the confirm / apply / undo routes check it before touching an approval). */
export const needsStepUp = (tool: ToolSpec): boolean => stepUps.has(tool);
/** The merchant's own RBAC + plan gate of a change tool, runnable without building a preview (the confirm route re-checks it so a role downgrade between preview and press is logged as `rejected:permission`). */
export const gateOf = (tool: ToolSpec): ((ctx: TurnCtx) => Promise<void>) | undefined =>
  gates.get(tool);

/** ONE place that enforces "the card shows every value that is written": a tool that declares per-item rows must show as many items as it writes. */
function assertCardShowsEveryWrite(tool: string, x: Pick<Described, 'items'>): void {
  if (x.items && x.items.shown !== x.items.written)
    throw new Error(
      `CARD_HIDES_VALUES: ${tool} would write ${x.items.written} item(s) but its card shows ${x.items.shown}. Prepare smaller groups so every item is on the card.`
    );
}

/** Row labels of the text fields: [Arabic, English, other English labels the tools use for the same field]. A field without one shows its own name, and the class test then fails. */
const FIELD_LABELS: Record<string, [string, string, ...string[]]> = {
  name: ['الاسم', 'Name', 'English name', 'Promotion name', 'Bundle name'],
  nameAr: ['الاسم بالعربي', 'Arabic name', 'Name (Arabic)'],
  title: ['العنوان', 'Title'],
  titleAr: ['العنوان بالعربي', 'Arabic title', 'Title (Arabic)'],
  slug: ['الرابط', 'Link name'],
  code: ['الكود', 'Code'],
  description: ['الوصف', 'Description', 'English description'],
  descriptionAr: ['الوصف بالعربي', 'Arabic description', 'Description (Arabic)'],
  excerpt: ['الملخص', 'Summary text'],
  excerptAr: ['الملخص بالعربي', 'Arabic summary text'],
  content: ['النص', 'Text'],
  contentAr: ['النص بالعربي', 'Arabic text'],
  startsAt: ['يبدأ في', 'Starts at'],
  expiresAt: ['ينتهي في', 'Ends at', 'Expires at'],
  expectedDate: ['تاريخ الوصول المتوقع', 'Expected date'],
  note: ['ملاحظة', 'Note'],
  notes: ['ملاحظات', 'Notes'],
  notesAr: ['ملاحظات بالعربي', 'Arabic notes'],
  reason: ['السبب', 'Reason'],
  question: ['السؤال', 'Question'],
  questionAr: ['السؤال بالعربي', 'Arabic question'],
  answer: ['الإجابة', 'Answer'],
  answerAr: ['الإجابة بالعربي', 'Arabic answer'],
  tags: ['التاجات', 'Tags'],
  searchTerms: ['كلمات البحث', 'Search words'],
  categoryName: ['التصنيف', 'Category'],
  customerName: ['اسم العميل', 'Customer'],
  contactName: ['اسم المسؤول', 'Contact name'],
  carrierName: ['شركة الشحن', 'Delivery company'],
  address: ['العنوان', 'Address'],
  city: ['المدينة', 'City'],
  phone: ['التليفون', 'Phone', 'Phone number'],
  email: ['الإيميل', 'Email', 'E-mail'],
};
type JsonSchema = {
  type?: string;
  enum?: string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
};
const PRODUCT_KEYS = /^(product|scopeProduct|crossSellProduct|upsellProduct)Ids?$/;
/** A stored moment (what `f.when` and toISOString give). */
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const readable = (v: unknown): unknown => (typeof v === 'string' && UTC.test(v) ? whenText(v) : v);

type Owner = { productId: string; variantId?: string | null };
const ownerKey = (o: Owner): string => `${o.productId}/${o.variantId ?? ''}`;
/** row -> the product (and option) it is about. DECLARED by the tool with `forProduct`; never guessed from a name in a text. */
const rowOwner = new WeakMap<PreviewRow, Owner>();
export function forProduct(
  r: PreviewRow,
  productId: string,
  variantId?: string | null
): PreviewRow {
  rowOwner.set(r, { productId, variantId: variantId ?? null });
  return r;
}

/** Marks a row as being about ONE customer. The id is stored with the card, so an erasure finds the row without its name (packages/repo/src/do/redact-cards.ts). */
export const forCustomer = (customerId: string, r: PreviewRow): PreviewRow =>
  ({ ...r, customerId }) as PreviewRow;
/** row -> the argument it shows. DECLARED by the tool with `forField` (`diffRows` does it for every row). */
const rowField = new WeakMap<PreviewRow, string>();
export function forField(key: string, r: PreviewRow): PreviewRow {
  rowField.set(r, key);
  return r;
}

/**
 * ONE place that keeps "the card shows every value that is written", from the ARGUMENTS and the rows. A text counts as shown only by a row of its OWN: the field's
 * label (or the product it belongs to) and the complete value, each row used once. The summary, a value inside a longer text, or the same words under another label
 * never count. A moment (`f.when`) is shown as its Cairo time. Every record an id points at is on the card by its readable identity (target-identity.ts), also when
 * one small field changes; one that cannot be named, or cannot be told from another one, refuses the card.
 * Numbers, yes/no and choices are the tool's own rows: workers-do/assistant-card-shows-every-value.test.ts proves those, and only proven tools are on.
 */
async function completeCard(
  ctx: TurnCtx,
  schema: JsonSchema,
  args: unknown,
  given: PreviewRow[],
  masked: string[]
): Promise<PreviewRow[]> {
  const rows = given.map(r => {
    const next: PreviewRow = { ...r, before: readable(r.before), after: readable(r.after) };
    const o = rowOwner.get(r);
    if (o) rowOwner.set(next, o);
    const field = rowField.get(r);
    if (field) rowField.set(next, field);
    return next;
  });
  const extra: PreviewRow[] = [];
  const used = new Set<PreviewRow>();
  const claim = (key: string, value: unknown, owner: Owner | null): boolean => {
    const want = canonicalJson(value);
    const labels = FIELD_LABELS[key] ?? [key, key];
    const hit = rows.find(r => {
      if (used.has(r) || canonicalJson(r.after ?? null) !== want) return false;
      const o = rowOwner.get(r);
      if (owner) return !!o && ownerKey(o) === ownerKey(owner);
      const field = rowField.get(r);
      return !o && (field ? field === key : labels.slice(1).includes(r.label.en));
    });
    if (hit) used.add(hit);
    return !!hit;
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
  /** The name alone; what tells it apart is added to the finished rows below. */
  const bare = async (o: Owner) => {
    const s = subjectOf(await product(o.productId), o.variantId);
    if (!s.name || (o.variantId && !s.variant?.title))
      throw new Error('CARD_HIDES_VALUES: a product or option of this change cannot be named.');
    const tail = s.variant ? ` · ${s.variant.title}` : '';
    return { subject: s, text: pair(`${s.nameAr ?? s.name}${tail}`, `${s.name}${tail}`) };
  };
  const refs = new Map<string, Set<string>>();
  const owners = new Map<string, Owner>();
  const own = (o: Owner): Owner => {
    if (!owners.has(ownerKey(o))) owners.set(ownerKey(o), o);
    return o;
  };
  const walk = async (
    js: JsonSchema | undefined,
    v: unknown,
    key: string,
    owner: Owner | null
  ): Promise<void> => {
    if (v === null || v === undefined) return;
    if (Array.isArray(v)) {
      const ids = /Ids$/.test(key) || JSON.stringify(v).includes('"productId"');
      if (!ids && v.length && claim(key, v, owner)) return; // one row holds the complete list
      for (const item of v) await walk(js?.items, item, key, owner);
      return;
    }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const nested = key !== '';
      const inner =
        nested && typeof o.productId === 'string'
          ? own({
              productId: o.productId,
              variantId: typeof o.variantId === 'string' ? o.variantId : null,
            })
          : owner;
      for (const [k, x] of Object.entries(o))
        if (k !== 'productId' && k !== 'variantId') await walk(js?.properties?.[k], x, k, inner);
      return;
    }
    if (typeof v !== 'string' || !v || js?.enum || masked.includes(key)) return;
    if (PRODUCT_KEYS.test(key)) {
      own({ productId: v });
      return;
    }
    if (/Ids?$/.test(key)) {
      const field = key.replace(/Ids$/, 'Id');
      refs.set(field, (refs.get(field) ?? new Set()).add(v));
      return;
    }
    if (js?.description?.includes('Copy EXACTLY')) return; // an amount (f.pounds): a number
    const shown = /At$/.test(key) && UTC.test(v) ? whenText(v) : v;
    if (claim(key, shown, owner)) return;
    const [ar, en] = FIELD_LABELS[key] ?? [key, key];
    const r = row(ar, en, null, shown);
    if (owner) {
      const n = await bare(owner);
      r.label = pair(`${n.text.ar}: ${ar}`, `${n.text.en}: ${en}`);
      forProduct(r, owner.productId, owner.variantId);
    }
    extra.push(r);
  };
  await walk(schema, args, '', null);

  // Every other record an id points at (a coupon, a branch, a category, an area) has its readable identity on the card, FIRST: also when one small field changes.
  const records: PreviewRow[] = [];
  for (const [field, ids] of refs) {
    const list = [...ids];
    const named1 = await readInStoreContext(ctx.storeId, () =>
      recordTexts(ctx.storeId, field, list, unclearFor(ctx))
    );
    for (const text of named1?.texts ?? []) {
      const want = canonicalJson(text);
      const has = rows.some(
        r =>
          r.label.en.endsWith(`: ${text.en}`) ||
          (Array.isArray(r.after) ? r.after : [r.after]).some(
            x => canonicalJson(x ?? null) === want
          )
      );
      if (!has) records.push(row(named1!.label[0], named1!.label[1], null, text));
    }
  }
  // Every product / option id of the arguments, one by one.
  for (const [k, o] of owners)
    if (![...rows, ...extra].some(r => rowOwner.has(r) && ownerKey(rowOwner.get(r)!) === k)) {
      const n = await bare(o);
      extra.push(
        forProduct(row('المنتج', 'Product', null, n.text), o.productId, o.variantId ?? null)
      );
    }
  // A product (or option) whose name is not its own in this store carries what tells it apart, in every row about it (target-identity.ts).
  const all = [...records, ...rows, ...extra];
  const linked = all.filter(r => rowOwner.has(r));
  const top = args as Record<string, unknown> | null;
  const subject: Owner | null =
    top && typeof top.productId === 'string'
      ? {
          productId: top.productId,
          variantId: typeof top.variantId === 'string' ? top.variantId : null,
        }
      : null;
  const about = [...linked.map(r => rowOwner.get(r)!), ...(subject ? [subject] : [])];
  const marks = await readInStoreContext(ctx.storeId, () =>
    nameProducts(
      ctx.storeId,
      about.map(o => o.productId),
      unclearFor(ctx)
    )
  );
  const marksOf = async (o: Owner) => {
    const p = marks.get(o.productId);
    if (!p) throw new Error('CARD_HIDES_VALUES: a product of this change cannot be named.');
    const v = o.variantId
      ? nameOption(
          ((await product(o.productId)).variants ?? []) as Array<Record<string, unknown>>,
          o.variantId,
          unclearFor(ctx)
        )
      : null;
    return { product: p.mark, option: v?.mark ?? null };
  };
  for (const r of linked) {
    const m = await marksOf(rowOwner.get(r)!);
    for (const mark of [m.product, m.option])
      if (mark && r.label.en === 'Product') {
        const t = r.after as { ar: string; en: string };
        r.after = pair(`${t.ar} · ${mark.ar}`, `${t.en} · ${mark.en}`);
      } else if (mark) r.label = pair(`${r.label.ar} · ${mark.ar}`, `${r.label.en} · ${mark.en}`);
  }
  // A change of ONE product says which one (name, photo, price now, option) in a row the card shows at the top. LAST here, so a tool's own rows keep their place.
  if (subject) {
    const { subject: s } = await bare(subject);
    const m = await marksOf(subject);
    all.push(
      subjectRow({
        ...s,
        ...(m.product ? { mark: m.product } : {}),
        variant: s.variant && m.option ? { ...s.variant, mark: m.option } : s.variant,
      })
    );
  }
  return all;
}

/** The contexts of an undo: its target is the record that was changed, so it is never refused for reading like another one (target-identity.ts). */
const undoContexts = new WeakSet<object>();
export const unclearFor = (ctx: TurnCtx): Unclear => (undoContexts.has(ctx) ? 'undo' : 'refuse');
/** The same tool for the undo adapter (adapter.ts `undoing`), with every check of the original. */
export function forUndoing(t: ToolSpec): ToolSpec {
  if (!t.preview) return t;
  const copy: ToolSpec = {
    ...t,
    preview: (ctx, a) => {
      const c = { ...ctx };
      undoContexts.add(c);
      return t.preview!(c, a);
    },
  };
  if (gates.has(t)) gates.set(copy, gates.get(t)!);
  if (requirements.has(t)) requirements.set(copy, requirements.get(t)!);
  if (stepUps.has(t)) stepUps.add(copy);
  return copy;
}

/**
 * The preview gate, telling a ROLE refusal apart: it throws `ToolForbidden` (the assistant then says to ask the store owner) and keeps the gate's
 * message. `MerchantForbidden` covers plan refusals too, so a refused gate is asked again without the plan feature: still refused means the role.
 */
async function assertMayPreview(g: MerchantGate): Promise<void> {
  try {
    await assertMerchantMay(g);
  } catch (err) {
    if (!(err instanceof MerchantForbidden)) throw err;
    const { feature, ...roleOnly } = g;
    const refused = feature
      ? await assertMerchantMay(roleOnly).then(
          () => null,
          (again: unknown) => again
        )
      : err;
    if (!refused) throw err; // the role is fine: the plan refused
    if (!(refused instanceof MerchantForbidden)) throw refused;
    throw Object.assign(new ToolForbidden(), { message: refused.message, cause: refused });
  }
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
      await assertMayPreview(gate(ctx)); // a merchant who may not do this never gets a card for it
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
      // Which product, and every text, date and product of the arguments: card-complete rows, never inferred from what the card happens to say.
      const rows = await completeCard(
        ctx,
        d.schema.jsonSchema as JsonSchema,
        a,
        x.rows,
        d.masked ?? []
      );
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
        const auditDetails: Record<string, unknown> = {
          via: 'assistant',
          conversationId: ctx.conversationId,
          ...d.audit.details?.(a),
        };
        const result = await runAsMerchant(
          {
            ...gate(ctx),
            actor: 'assistant',
            audit: {
              action: d.audit.action,
              resourceType: d.audit.resourceType,
              resourceId: d.audit.resourceId?.(a),
            },
            details: auditDetails,
          },
          async () => d.run(ctx, a, await d.state(ctx, a), auditDetails)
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
  requirements.set(spec, d.gate);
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
    forField(k, row(labels[k]?.[0] ?? k, labels[k]?.[1] ?? k, before[k] ?? null, after[k]))
  );
}
