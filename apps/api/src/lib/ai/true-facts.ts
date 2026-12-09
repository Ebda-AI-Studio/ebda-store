/**
 * TRUE-FACTS-1: an AI text that a shopper, a search engine or an AI assistant can read says only what the
 * given facts say. One rule for every instruction (`TRUE_FACTS_RULE`), one pure check after the model
 * (`findForbiddenClaims`), and one guard that retries once and then drops the text (`guardFields`).
 *
 * Why a check and not only an instruction: an instruction alone made a live shop say "fast shipping across
 * Egypt and the GCC" and "premium cotton blend" for a shop that delivers only in Egypt and a product with no
 * material given. The facts it may use: the shop's real delivery countries, and the product's own words.
 *
 * Stale-proof by design (sizes, delivery area, fee and return window change later): AI texts do NOT repeat a
 * delivery fee, a free-over amount, a delivery time or a return window; the page and the shipping/returns pages
 * own those. They may name only the delivery countries, and only when the shop has delivery settings.
 */
import logger from '../logger';

export interface ShopFacts {
  /** English country names the shop really delivers to ("Egypt"); empty = no delivery settings = no delivery words. */
  deliversIn: string[];
}

export const NO_SHOP_FACTS: ShopFacts = { deliversIn: [] };

export const TRUE_FACTS_RULE =
  'TRUTH RULE: use only the given facts. Add no delivery, material, quality, origin, warranty, returns, ' +
  'discount, price, audience or certificate claim, and no country outside the delivery area. Leave out what is missing.';

/** The facts block for a prompt: only what is true for this shop. */
export function renderShopFacts(facts: ShopFacts): string {
  return facts.deliversIn.length > 0
    ? `Delivery facts: the shop delivers only in ${facts.deliversIn.join(', ')}. Do not state a fee, a time or free delivery.`
    : 'Delivery facts: no delivery settings are known. Do not write any delivery or shipping words.';
}

/** Lowercase, Arabic letters folded (alef forms, ya, ta marbuta), marks removed, Arabic digits to ASCII. */
export function normalizeClaimText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ً-ٟـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, d => String(d.charCodeAt(0) - 0x06f0));
}

const uniq = (a: string[]): string[] => Array.from(new Set(a));

const compile = (w: string): RegExp =>
  /[؀-ۿ]/.test(w)
    ? new RegExp(normalizeClaimText(w), 'u')
    : new RegExp(`(?<![a-z0-9])(?:${w})(?![a-z0-9])`, 'iu');

interface Group {
  id: string;
  words: string[];
  /** region groups: the shop may state it when it delivers there */
  country?: boolean;
}
const g = (id: string, words: string[], country = false): Group => ({ id, words, country });

const MATERIAL: Group[] = [
  g('material', ['cottons?', 'قطن']),
  g('material', ['linen', 'كتان']),
  g('material', ['silk', 'حرير']),
  g('material', ['wool', 'woollen', 'صوف']),
  g('material', ['leather', 'جلد', 'جلود']),
  g('material', ['polyester', 'بوليستر', 'بولي استر']),
  g('material', ['denim', 'جينز']),
  g('material', ['cashmere', 'كشمير']),
  g('material', ['satin', 'ساتان']),
  g('material', ['velvet', 'قطيفه', 'مخمل']),
  g('material', ['nylon', 'نايلون']),
  g('material', ['viscose', 'فيسكوز']),
  g('material', ['suede', 'شامواه']),
  g('material', ['stainless steel', 'steel', 'ستانلس', 'استانلس', 'ستيل']),
  g('material', ['wood', 'wooden', 'خشب']),
  g('material', ['ceramic', 'سيراميك', 'فخار']),
  g('material', ['glass', 'زجاج']),
  g('material', ['bamboo', 'بامبو']),
  g('material', ['rubber', 'مطاط']),
  g('material', ['plastic', 'بلاستيك']),
  g('material', ['spandex', 'elastane', 'lycra', 'ليكرا']),
  g('material', ['fleece', 'فليس']),
];
const QUALITY = g('quality', [
  'premium',
  'high[- ]quality',
  'top[- ]quality',
  'best[- ]quality',
  'quality (?:material|materials|fabric)',
  'finest',
  'superior',
  'luxury',
  'luxurious',
  'durable',
  'long[- ]lasting',
  'genuine',
  'authentic',
  'first[- ]class',
  'جوده عاليه',
  'عاليه الجوده',
  'جوده ممتازه',
  'افضل جوده',
  'فاخر',
  'متين',
  'اصلي',
  'خامه',
  'خامات',
]);
const AUDIENCE: Group[] = [
  g('audience', ['men', "men's", 'mens', 'man', 'gentlemen', 'رجال', 'رجالي']),
  g('audience', [
    'women',
    "women's",
    'womens',
    'woman',
    'ladies',
    'نساء',
    'حريمي',
    'نسائي',
    'سيدات',
  ]),
  g('audience', [
    'kids?',
    'children',
    'boys?',
    'girls?',
    'infants?',
    'اطفال',
    'ولادي',
    'بناتي',
    'اولاد',
    'بنات',
  ]),
  g('audience', ['unisex', 'جنسين']),
];
const OTHER: Group[] = [
  g('percent', ['\\d+(?:[.,]\\d+)?\\s*%', '\\d+\\s*percent', 'بالمئه']),
  g('price', [
    '(?:egp|le|l\\.e\\.?|usd|sar|aed|kwd|\\$|£|€)\\s*\\d+',
    '\\d+(?:[.,]\\d+)?\\s*(?:egp|le|l\\.e\\.?|usd|sar|aed|kwd|\\$|£|€|جنيه|ج\\.م|ريال|درهم|دينار)',
    '\\d+\\s*(?:جنيه|ج\\.م|ريال|درهم|دينار)',
  ]),
  g('discount', [
    'discounts?',
    'sale',
    'coupons?',
    'promo(?:tion)?(?: code)?',
    'clearance',
    'خصم',
    'تخفيض',
    'تخفيضات',
    'كوبون',
  ]),
  g('warranty', ['warrant(?:y|ies)', 'guarantee[ds]?', 'money[- ]back', 'ضمان', 'كفاله']),
  g('returns', ['returns?', 'refunds?', 'exchanges?', 'استرجاع', 'ارجاع', 'استبدال', 'استرداد']),
  g('origin', [
    'made in',
    'imported',
    'hand-?made',
    'hand-?crafted',
    'locally made',
    'صنع في',
    'صناعه',
    'مستورد',
    'يدوي',
    'هاند ميد',
  ]),
  g('certificate', [
    'certified',
    'certificat(?:e|ion)',
    'organic',
    'halal',
    'iso \\d+',
    'fda',
    'ce[- ]marked',
    'dermatologically',
    'clinically',
    'حاصل علي',
    'معتمد',
    'شهاده',
    'عضوي',
    'حلال',
  ]),
];
const REGIONS: Group[] = [
  g('region', [
    'gcc',
    'gulf',
    'arab countr(?:y|ies)',
    'arab world',
    'middle east',
    'mena',
    'worldwide',
    'international(?:ly)?',
    'globally',
    'all over the world',
    'europe',
    'الخليج',
    'خليجي',
    'الدول العربيه',
    'الوطن العربي',
    'الشرق الاوسط',
    'عالميا',
    'حول العالم',
    'دوليا',
    'اوروبا',
  ]),
  g('region', ['saudi(?: arabia)?', 'ksa', 'riyadh', 'السعوديه', 'الرياض'], true),
  g('region', ['uae', 'emirates', 'dubai', 'abu dhabi', 'الامارات', 'دبي', 'ابوظبي'], true),
  g('region', ['kuwait', 'الكويت'], true),
  g('region', ['qatar', 'doha', 'قطر', 'الدوحه'], true),
  g('region', ['bahrain', 'البحرين'], true),
  g('region', ['oman', 'muscat', 'سلطنه عمان', 'مسقط'], true),
  g('region', ['jordan', 'amman', 'الاردن'], true),
  g('region', ['lebanon', 'beirut', 'لبنان'], true),
  g('region', ['iraq', 'العراق'], true),
  g('region', ['libya', 'ليبيا'], true),
  g('region', ['sudan', 'السودان'], true),
  g('region', ['morocco', 'المغرب'], true),
  g('region', ['usa', 'united states', 'america', 'امريكا'], true),
  g('region', ['uk', 'united kingdom', 'britain', 'london', 'بريطانيا'], true),
];

const compileGroup = (grp: Group) => ({ ...grp, res: grp.words.map(compile) });
const SOURCE_GROUPS = [...MATERIAL, QUALITY, ...AUDIENCE, ...OTHER, ...REGIONS].map(compileGroup);

// Delivery vocabulary and the clause modifiers that turn it into a promise.
const DELIVERY =
  /(?<![a-z])(?:ship(?:s|ped|ping)?|deliver(?:s|y|ies|ed|ing)?|dispatch(?:ed)?)(?![a-z])|توصيل|شحن|نوصل|يوصل|توصل|بنوصل|وصول/u;
const FREE = /(?<![a-z])free(?![a-z])|مجان/u;
const SPEED =
  /(?<![a-z])(?:fast|quick|quickly|rapid|express|same[- ]day|next[- ]day|overnight|speedy|swift|instant|\d+\s*(?:-\s*\d+\s*)?(?:hours?|days?|business days?))(?![a-z])|سريع|بسرعه|نفس اليوم|فوري|خلال|ساعه|ساعات|ايام/u;
const NATIONWIDE =
  /(?<![a-z])(?:across|all over|throughout|nationwide|countrywide|every governorate|all governorates|anywhere|whole country|everywhere)(?![a-z])|جميع انحاء|كل انحاء|كل المحافظات|جميع المحافظات|لكل مصر|كل مصر|في كل مكان|لكل مكان|اي مكان/u;

export interface ClaimContext {
  facts: ShopFacts;
  /** the merchant's own words: product name, description, categories, store name, in both languages */
  sourceText: string;
  /** rule ids the source text itself already carries (a translation of the merchant's own claim): not flagged again */
  allowIds?: readonly string[];
}

const inText = (res: RegExp[], t: string) => res.some(r => r.test(t));

/**
 * Forbidden claims in `text`, as rule ids (no text is returned, so a log line cannot leak the copy).
 * A claim is allowed when the merchant's own words (`sourceText`) carry the same idea in either language.
 */
export function findForbiddenClaims(text: string, ctx: ClaimContext): string[] {
  const t = normalizeClaimText(text);
  const src = normalizeClaimText(ctx.sourceText);
  const hits = new Set<string>();
  const deliversIn = ctx.facts.deliversIn.map(normalizeClaimText);

  for (const grp of SOURCE_GROUPS) {
    if (!inText(grp.res, t)) continue;
    if (inText(grp.res, src)) continue;
    if (grp.country && deliversIn.some(d => inText(grp.res, d))) continue;
    hits.add(grp.id);
  }

  for (const clause of t.split(/[.!?؟;؛,،\n|•]+/u)) {
    const d = clause.match(DELIVERY);
    if (!d || src.includes(d[0])) continue;
    if (ctx.facts.deliversIn.length === 0) {
      hits.add('delivery-no-facts');
      continue;
    }
    const checks: Array<[string, RegExp]> = [
      ['free-delivery', FREE],
      ['speed', SPEED],
      ['nationwide', NATIONWIDE],
    ];
    for (const [id, re] of checks) {
      const m = clause.match(re);
      if (m && !src.includes(m[0])) hits.add(id);
    }
  }
  return [...hits].filter(id => !ctx.allowIds?.includes(id));
}

/** The facts a text may rest on: the merchant's own words. */
export function sourceTextOf(...parts: Array<string | null | undefined>): string {
  return parts.filter((p): p is string => !!p && p.trim() !== '').join(' \n ');
}

export interface GuardResult<T extends Record<string, string>> {
  fields: T;
  /** field -> rule ids still hit after the retry (the field is emptied) */
  dropped: Record<string, string[]>;
  retried: boolean;
}

/**
 * Run a text generation under the claim check. First answer clean: kept. Otherwise ONE retry whose note names
 * the rule ids (never the offending text). Still hit: that field becomes '' (the caller's normal fallback applies)
 * and the count is logged with the rule ids only.
 */
export async function guardFields<T extends Record<string, string>>(
  generate: (retryNote?: string) => Promise<T>,
  ctx: ClaimContext,
  onDrop?: (field: string, ruleIds: string[]) => void
): Promise<GuardResult<T>> {
  const check = (f: T): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(f)) {
      if (typeof v !== 'string' || !v) continue;
      const h = findForbiddenClaims(v, ctx);
      if (h.length > 0) out[k] = h;
    }
    return out;
  };
  let fields = await generate();
  let hits = check(fields);
  let retried = false;
  if (Object.keys(hits).length > 0) {
    retried = true;
    const ids = [...new Set(Object.values(hits).flat())];
    fields = await generate(
      `Your previous answer stated claims that are not in the facts (${ids.join(', ')}). ` +
        'Write it again and leave those ideas out completely.'
    );
    hits = check(fields);
  }
  const dropped: Record<string, string[]> = {};
  const next = { ...fields } as Record<string, string>;
  for (const [k, ids] of Object.entries(hits)) {
    next[k] = '';
    dropped[k] = ids;
    onDrop?.(k, ids);
  }
  if (Object.keys(dropped).length > 0) {
    logger.warn(
      {
        droppedFields: Object.keys(dropped).length,
        rules: uniq(Object.values(dropped).flat()),
      },
      '[ai-true-facts] a generated text stated a claim outside the facts and was not stored'
    );
  }
  return { fields: next as T, dropped, retried };
}

/**
 * The same guard for a LIST of items (FAQ pairs): one retry that names the rule ids when any item hits; after it,
 * items that still hit are left out. Returns the kept items and how many were left out (counted in the log, no text).
 */
export async function guardList<T>(
  generate: (retryNote?: string) => Promise<T[]>,
  textsOf: (item: T) => string[],
  ctx: ClaimContext
): Promise<{ items: T[]; dropped: number; retried: boolean }> {
  const hitsOf = (list: T[]): string[][] =>
    list.map(it => [...new Set(textsOf(it).flatMap(t => (t ? findForbiddenClaims(t, ctx) : [])))]);
  let items = await generate();
  let hits = hitsOf(items);
  let retried = false;
  if (hits.some(h => h.length > 0)) {
    retried = true;
    const ids = [...new Set(hits.flat())];
    items = await generate(
      `Your previous answer stated claims that are not in the facts (${ids.join(', ')}). ` +
        'Write it again and leave those ideas out completely.'
    );
    hits = hitsOf(items);
  }
  const kept = items.filter((_, i) => hits[i].length === 0);
  const dropped = items.length - kept.length;
  if (dropped > 0) {
    logger.warn(
      { dropped, rules: uniq(hits.flat()) },
      '[ai-true-facts] generated items stated a claim outside the facts and were not stored'
    );
  }
  return { items: kept, dropped, retried };
}
