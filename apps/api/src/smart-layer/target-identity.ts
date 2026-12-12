/**
 * WHO a change card is about, in words a merchant can read: the ONE place that names a target. Rule: a card for one target is never identical to a card for another.
 * A target has a name; when another one in the store reads the same (in Arabic or in English) the facts that tell it apart are added (code, price, the category it is
 * in, the address). An id or a photo is not a fact. When even the facts read the same the change is refused and the screen to use is named.
 * An undo is never refused for that: its target is the record that was changed, nobody picks it. Its card says so instead.
 * The services are loaded on first use (see product-lookup.ts).
 */
import { identityRows } from './identity-reads';
import { moneyText } from './money';
import { priceWords, subjectOf } from './product-subject';
import { whenText } from './when';

type Both = { ar: string; en: string };
type Rec = Record<string, unknown>;
type Target = {
  id: string;
  name: Both;
  /** Always part of the name (a branch is its name and its address). */
  always?: Both | null;
  facts: Array<Both | null>;
};
/** When nothing tells two records apart: refuse the change, say "the same one" (an undo), or just show the name (a record that is only mentioned, not changed). */
export type Unclear = 'refuse' | 'undo' | 'show';
type Named = { name: Both; mark: Both | null; text: Both };

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const both = (ar: unknown, en: unknown): Both => ({
  ar: str(ar) || str(en),
  en: str(en) || str(ar),
});
const plain = (v: unknown): Both | null => (str(v) ? both(v, v) : null);
const code = (v: unknown): Both | null =>
  str(v) ? { ar: `كود ${str(v)}`, en: `code ${str(v)}` } : null;
const price = (v: unknown): Both | null => {
  const t = typeof v === 'number' ? moneyText(v) : null;
  return t ? { ar: t.replace(/EGP/, 'جنيه'), en: t } : null;
};
/** Two texts that look the same on a screen are the same: case, spaces, invisible signs, Arabic tatweel and vowel marks. */
const look = (s: string): string =>
  s
    .normalize('NFKC')
    .replace(/[\p{Cf}ـً-ْ]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
const LANGS = ['ar', 'en'] as const;
const alike = (a: Both, b: Both): boolean => LANGS.some(l => look(a[l]) === look(b[l]));
const join = (parts: Array<Both | null | undefined>): Both => {
  const on = (l: 'ar' | 'en') => parts.flatMap(p => (p?.[l] ? [p[l]] : [])).join(' · ');
  return { ar: on('ar'), en: on('en') };
};

function nameOne(t: Target, all: Target[], screen: string, mode: Unclear): Named {
  if (!t.name.en) throw new Error('CARD_HIDES_VALUES: a target of this change has no name.');
  const rivals = all.filter(o => o.id !== t.id && alike(o.name, t.name));
  if (!rivals.length)
    return { name: t.name, mark: t.always ?? null, text: join([t.name, t.always]) };
  // the name in the other language can be what differs
  const other: Both = { ar: t.name.en, en: t.name.ar };
  const mark = (x: Target, o: Both): Both =>
    join([x.always, ...x.facts, look(o.ar) === look(o.en) ? null : o]);
  const own = mark(t, other);
  const unclear = rivals.some(r =>
    alike(join([r.name, mark(r, { ar: r.name.en, en: r.name.ar })]), join([t.name, own]))
  );
  if (unclear && mode === 'refuse')
    throw new Error(
      `TARGET_UNCLEAR: more than one record reads "${join([t.name, own]).en}" and nothing on a card tells them apart. Do not guess and do not try again: tell the merchant to make this change on the ${screen} screen.`
    );
  const full =
    unclear && mode === 'undo'
      ? join([own, { ar: 'نفس اللي اتغيّر قبل كده', en: 'the same one that was changed' }])
      : own;
  return { name: t.name, mark: full, text: join([t.name, full]) };
}

// ---- products and their options --------------------------------------------------------------------------------------------------------------
const named = (p: Rec, facts: Array<Both | null>): Target => ({
  id: String(p.id),
  name: both(p.nameAr, p.name),
  facts,
});
const priceFact = (t: string | null | undefined): Both | null =>
  t ? { ar: t.replace('EGP', 'جنيه'), en: t } : null;
const chunks = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * The products among `ids`, named. No LIKE (a store's Durable Object refuses a pattern over 50 bytes, so a long name broke the card and its undo):
 * the live products' names are read whole and compared in code with the same `look` as every other twin check, grouped by that key
 * (one pass, not every product against every product). Then the facts of the targets and of their twins.
 */
export async function nameProducts(
  storeId: string,
  ids: string[],
  unclear: Unclear = 'refuse'
): Promise<Map<string, Named>> {
  const read = async (where: Rec, names: boolean): Promise<Rec[]> =>
    identityRows(storeId, names ? 'productNames' : 'product', where);
  const own: Target[] = [];
  for (const part of chunks([...new Set(ids)], 50))
    own.push(...(await read({ id: { in: part } }, true)).map(p => named(p, [])));
  // no product of this store among the ids: nothing to name, so the catalogue is not read at all
  if (!own.length) return new Map();
  const all = new Map(own.map(t => [t.id, t]));
  const byLook = new Map<string, string[]>();
  const keys = (t: Target) => LANGS.map(l => `${l}:${look(t.name[l])}`);
  const add = (t: Target) => {
    for (const k of new Set(keys(t))) byLook.set(k, [...(byLook.get(k) ?? []), t.id]);
  };
  for (const p of await read({ deletedAt: null }, true)) {
    const id = String(p.id);
    if (!all.has(id)) all.set(id, named(p, []));
  }
  for (const t of all.values()) add(t);
  const twins = (t: Target): Target[] => {
    const found = new Set(keys(t).flatMap(k => byLook.get(k) ?? []));
    found.delete(t.id);
    return [...found].map(id => all.get(id)!);
  };
  const clash = new Map<string, Target[]>(own.map(t => [t.id, twins(t)]));
  const withFacts = new Set(
    [...clash].flatMap(([id, rs]) => (rs.length ? [id, ...rs.map(r => r.id)] : []))
  );
  for (const part of chunks([...withFacts], 50))
    for (const p of await read({ id: { in: part } }, false))
      all.set(String(p.id), named(p, [code(p.sku), priceFact(priceWords(subjectOf(p)))]));
  return new Map(
    own.map(t => {
      const me = all.get(t.id)!;
      const group = [me, ...twins(me).map(r => all.get(r.id)!)];
      return [t.id, nameOne(me, group, 'Products', unclear)];
    })
  );
}

/** One option among the options of its product. */
export function nameOption(variants: Rec[], variantId: string, unclear: Unclear = 'refuse'): Named {
  const all = variants.map(v => ({
    id: String(v.id),
    name: both(v.title, v.title),
    facts: [code(v.sku), priceFact(priceWords(subjectOf({ variants }, String(v.id))))],
  }));
  const t = all.find(v => v.id === variantId);
  if (!t) throw new Error('CARD_HIDES_VALUES: an option of this change cannot be named.');
  return nameOne(t, all, 'Products', unclear);
}

// ---- every other record a switched-on tool points at -------------------------------------------------------------------------------------------
type Kind = {
  label: [string, string];
  screen: string;
  all: (storeId: string) => Promise<Target[]>;
};
const when = (v: unknown, ar: string, en: string): Both | null => {
  if (!v) return null;
  const t = whenText(new Date(v as string).toISOString());
  return { ar: `${ar} ${t.ar}`, en: `${en} ${t.en}` };
};
const KINDS: Record<string, Kind> = {
  categoryId: {
    label: ['التصنيف', 'Category'],
    screen: 'Categories',
    all: async storeId => {
      const rows = await identityRows(storeId, 'category');
      const byId = new Map(rows.map(r => [r.id, both(r.nameAr, r.name)]));
      return rows.map(r => {
        const parent = byId.get(r.parentId);
        return {
          id: String(r.id),
          name: both(r.nameAr, r.name),
          facts: [
            parent
              ? { ar: `جوه ${parent.ar}`, en: `inside ${parent.en}` }
              : { ar: 'تصنيف رئيسي', en: 'top level' },
          ],
        };
      });
    },
  },
  locationId: {
    label: ['الفرع', 'Branch'],
    screen: 'Branding',
    all: async storeId => {
      const { LocationsService } = await import('../services/locations.service.js');
      return ((await LocationsService.list(storeId)) as unknown as Rec[]).map(l => ({
        id: String(l.id),
        name: both(l.nameAr, l.name),
        always: both(l.addressAr, l.address),
        facts: [plain(l.phone)],
      }));
    },
  },
  promotionId: {
    label: ['العرض', 'Promotion'],
    screen: 'Promotions',
    all: async storeId =>
      (await identityRows(storeId, 'promotion')).map(p => ({
        id: String(p.id),
        name: both(p.nameAr, p.name),
        facts: [
          p.type === 'percentage' ? plain(`${String(p.value)}%`) : price(p.value),
          when(p.startsAt, 'من', 'from'),
          when(p.expiresAt, 'لحد', 'until'),
        ],
      })),
  },
  rateId: {
    label: ['المنطقة', 'Area'],
    screen: 'Shipping',
    all: async storeId => {
      return (await identityRows(storeId, 'area')).map(r => ({
        id: String(r.id),
        name: join([both(r.governorateAr, r.governorate), both(r.areaAr, r.area)]),
        facts: [],
      }));
    },
  },
};
/** Records of one kind by id (`categoryId`, `locationId`, `promotionId`, `rateId`). An id that is not this store's is not in the result. */
export async function nameRecords(
  storeId: string,
  kind: string,
  ids: string[],
  unclear: Unclear = 'refuse'
): Promise<Map<string, Named>> {
  const k = KINDS[kind]!;
  const all = ids.length ? await k.all(storeId) : [];
  return new Map(
    all.filter(t => ids.includes(t.id)).map(t => [t.id, nameOne(t, all, k.screen, unclear)])
  );
}

/** A coupon is its code (unique in the store), with its name beside it. */
async function nameCoupon(storeId: string, id: string): Promise<Both> {
  const { CouponService } = await import('../services/coupon.service.js');
  const c = (await CouponService.getById(storeId, id)) as unknown as Rec;
  return join([plain(c.code), both(c.nameAr, c.name)]);
}
/** What an id field of a tool points at, for the card: the row label and one text per id. null = a kind this file does not know (only switched-off tools use those). */
export async function recordTexts(
  storeId: string,
  field: string,
  ids: string[],
  unclear: Unclear
): Promise<{ label: [string, string]; texts: Both[] } | null> {
  if (field === 'couponId')
    return {
      label: ['الكوبون', 'Coupon'],
      texts: await Promise.all(ids.map(id => nameCoupon(storeId, id))),
    };
  const k = KINDS[field];
  if (!k) return null;
  const named = await nameRecords(storeId, field, ids, unclear);
  if (ids.some(id => !named.has(id)))
    throw new Error('CARD_HIDES_VALUES: the record of this change cannot be named.');
  return { label: k.label, texts: ids.map(id => named.get(id)!.text) };
}
