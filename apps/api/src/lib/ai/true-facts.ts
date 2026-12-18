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
function normalizeClaimText(s: string): string {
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

// An Arabic word matches as a WORD: not inside another word (مجلد, صوفا, قطرة), but with the usual prefixes
// (ال و ف ب ل ك and their mixes) and endings (ة ه ي ية ات; folded: ه يه ات). A country takes the prefixes only.
const AR_LETTER = 'ء-ي';
const AR_PREFIX = '(?:ال|لل|[وفبلك])*';
const AR_ENDING = '(?:يه|ات|ه|ي)?';
const compile = (w: string, country = false): RegExp =>
  /[؀-ۿ]/.test(w)
    ? new RegExp(
        `(?<![${AR_LETTER}])${AR_PREFIX}(?:${normalizeClaimText(w)})${country ? '' : AR_ENDING}(?![${AR_LETTER}])`,
        'u'
      )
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
  'original',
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
    '(?:egp|le|l\\.e\\.?|usd|sar|aed|\\$|£|€)\\s*\\d+',
    '\\d+(?:[.,]\\d+)?\\s*(?:egp|le|l\\.e\\.?|usd|sar|aed|\\$|£|€|جنيه|ج\\.م|ريال|درهم|دينار)',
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

const compileGroup = (grp: Group) => ({
  ...grp,
  res: grp.words.map(w => compile(w, !!grp.country)),
});
const SOURCE_GROUPS = [...MATERIAL, QUALITY, ...AUDIENCE, ...OTHER, ...REGIONS].map(compileGroup);

// Delivery vocabulary and the clause modifiers that turn it into a promise.
const DELIVERY =
  /(?<![a-z])(?:ship(?:s|ped|ping)?|deliver(?:s|y|ies|ed|ing)?|dispatch(?:ed)?)(?![a-z])|توصيل|شحن|نوصل|يوصل|توصل|بنوصل|وصول/u;
const FREE = /(?<![a-z])free(?![a-z])|مجان/u;
const SPEED =
  /(?<![a-z])(?:fast|quick|quickly|rapid|express|same[- ]day|next[- ]day|overnight|speedy|swift|instant|\d+\s*(?:-\s*\d+\s*)?(?:hours?|days?|business days?))(?![a-z])|سريع|بسرعه|نفس اليوم|فوري|خلال|ساعه|ساعات|ايام/u;
const NATIONWIDE =
  /(?<![a-z])(?:across|all over|throughout|nationwide|countrywide|every governorate|all governorates|anywhere|whole country|everywhere)(?![a-z])|جميع انحاء|كل انحاء|كل المحافظات|جميع المحافظات|لكل مصر|كل مصر|في كل مكان|لكل مكان|اي مكان/u;

// Words with two meanings. A word is a claim only in its claim meaning; the source (and the sentence) decide.
const CHARGE_CTX =
  /charg(?:er|ing|e)|battery|batteries|cable|power ?bank|usb|adapter|شاحن|بطاريه|باور|كابل|كيبل|وصله شحن/u;
const SKIN_CTX = /(?<![a-z])skin(?![a-z])|skincare|بشره|بشرتك|بشرتي/u;
const DIAMETER_CTX = /diameter|(?<![a-z])dia(?![a-z])|قطره|محيط/u;
const ARRIVAL_SRC =
  /new arrivals?|just (?:arrived|landed)|(?<![a-z])arrivals?(?![a-z])|وصل(?:ت|نا)? حديث|وصول(?:ات)? (?:جديد|حديث)/u;
const ARRIVAL_PHRASE =
  /وصول(?:ات)?\s*(?:جديد\S*|حديث\S*)|وصل(?:ت|نا|وا)?\s+(?:حديث\S*|جديد\S*)|new arrivals?|just (?:arrived|landed)/gu;
const QATAR_MEASURE =
  /بقطر|قطر\s*(?:ال)?\S*\s*(?:\S+\s+)?\d|\d+(?:[.,]\d+)?\s*(?:سم|مم|cm|mm|inch|بوصه)?\s*(?:ب)?قطر/gu;

/** Take the words that only LOOK like a claim out of `t`, using what the source says. Pure; `t` and `src` are normalized. */
function maskAmbiguous(t: string, src: string, isSource = false): string {
  let out = t.replace(ARRIVAL_PHRASE, ' ').replace(QATAR_MEASURE, m => m.replace(/قطر/u, ' '));
  if (!isSource && ARRIVAL_SRC.test(src)) out = out.replace(/وصول(?:ات)?/gu, ' ');
  if (!isSource && DIAMETER_CTX.test(src)) out = out.replace(/قطر/gu, ' ');
  if (!isSource && SKIN_CTX.test(src)) out = out.replace(/جلد|جلود/gu, ' ');
  return out;
}

interface ClaimContext {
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
  const rawSrc = normalizeClaimText(ctx.sourceText);
  const t = maskAmbiguous(normalizeClaimText(text), rawSrc);
  const src = maskAmbiguous(rawSrc, rawSrc, true);
  const chargeCtx = CHARGE_CTX.test(rawSrc);
  const hits = new Set<string>();
  const deliversIn = ctx.facts.deliversIn.map(normalizeClaimText);

  for (const grp of SOURCE_GROUPS) {
    if (!inText(grp.res, t)) continue;
    if (inText(grp.res, src)) continue;
    if (grp.country && deliversIn.some(d => inText(grp.res, d))) continue;
    hits.add(grp.id);
  }

  // A clause ends at a full stop, not at a comma: "Delivery, 2-4 days" is one promise. (A dot between digits is no stop.)
  for (const clause of t.split(/(?<!\d)[.]|[.](?!\d)|[!?؟;؛\n|•]+/u)) {
    // شحن / charging: a charger, battery or cable in the source (or in the sentence) makes it charging, not shipping.
    const c = chargeCtx || CHARGE_CTX.test(clause) ? clause.replace(/شحن/gu, ' ') : clause;
    const d = c.match(DELIVERY);
    if (!d) continue;
    // A delivery word in the source allows the word itself, never a promise the source does not make with it.
    if (!src.includes(d[0]) && ctx.facts.deliversIn.length === 0) {
      hits.add('delivery-no-facts');
      continue;
    }
    const checks: Array<[string, RegExp]> = [
      ['free-delivery', FREE],
      ['speed', SPEED],
      ['nationwide', NATIONWIDE],
    ];
    for (const [id, re] of checks) {
      const m = c.match(re);
      if (m && !src.includes(m[0])) hits.add(id);
    }
  }
  return [...hits].filter(id => !ctx.allowIds?.includes(id));
}

/** The facts a text may rest on: the merchant's own words. */
export function sourceTextOf(...parts: Array<string | null | undefined>): string {
  return parts.filter((p): p is string => !!p && p.trim() !== '').join(' \n ');
}

/**
 * The ONE place that says which words a stored AI text may rest on. The writers and the refill job both call these,
 * so what a writer accepts the refill never flags (a second copy of the rules would drift and clear right texts).
 */
interface ProductClaimSource {
  storeName?: string | null;
  storeNameAr?: string | null;
  name?: string | null;
  nameAr?: string | null;
  description?: string | null;
  descriptionAr?: string | null;
  categoryNames?: ReadonlyArray<string | null | undefined>;
}

const productSourceText = (i: ProductClaimSource): string =>
  sourceTextOf(
    i.storeName,
    i.storeNameAr,
    i.name,
    i.nameAr,
    i.description,
    i.descriptionAr,
    (i.categoryNames ?? []).filter(Boolean).join(' ')
  );

/** Meta title / description (suggestSeo): the store, the entity and its categories; no delivery words at all. */
export function seoClaimContext(i: ProductClaimSource): ClaimContext {
  return { facts: NO_SHOP_FACTS, sourceText: productSourceText(i) };
}

/** Search words: the same source; the audience group is judged by the generator's own invented-attribute filter. */
export function searchTermsClaimContext(i: ProductClaimSource): ClaimContext {
  return { facts: NO_SHOP_FACTS, allowIds: ['audience'], sourceText: productSourceText(i) };
}

/** Store FAQs: the store, its categories and products, the real ways to pay, and the real delivery area. */
export function storeFaqClaimContext(
  facts: ShopFacts,
  i: {
    storeName?: string | null;
    storeNameAr?: string | null;
    description?: string | null;
    categoryNames?: string;
    productNames?: string;
    paymentWays?: string;
  }
): ClaimContext {
  return {
    facts,
    sourceText: sourceTextOf(
      i.storeName,
      i.storeNameAr,
      i.description,
      i.categoryNames,
      i.productNames,
      i.paymentWays
    ),
  };
}

interface GuardOpts {
  /** runs before the ONE retry (a paid call): throw (a quota cap) = no retry, the offending fields are dropped */
  beforeRetry?: () => Promise<void>;
}

async function mayRetry(opts: GuardOpts): Promise<boolean> {
  if (!opts.beforeRetry) return true;
  try {
    await opts.beforeRetry();
    return true;
  } catch {
    return false;
  }
}

/**
 * Thrown when the guard emptied the ONLY text a call was asked for (an alt text). It is not a failure: the caller skips
 * the item, and nothing retries the step.
 */
export class AiTextWithheld extends Error {
  constructor(message = 'The generated text stated a claim outside the facts and was withheld') {
    super(message);
    this.name = 'AiTextWithheld';
  }
}

interface GuardResult<T extends Record<string, string>> {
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
  opts: GuardOpts = {}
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
  if (Object.keys(hits).length > 0 && (await mayRetry(opts))) {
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
  ctx: ClaimContext,
  opts: GuardOpts = {}
): Promise<{ items: T[]; dropped: number; retried: boolean }> {
  const hitsOf = (list: T[]): string[][] =>
    list.map(it => [...new Set(textsOf(it).flatMap(t => (t ? findForbiddenClaims(t, ctx) : [])))]);
  let items = await generate();
  let hits = hitsOf(items);
  let retried = false;
  if (hits.some(h => h.length > 0) && (await mayRetry(opts))) {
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

/**
 * A text the guard emptied is never written over a value the row already has: leave the empty fields out of the write.
 */
export function withoutEmpty<T extends Record<string, string | undefined>>(o: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => typeof v === 'string' && v.trim() !== '')
  ) as Partial<T>;
}
