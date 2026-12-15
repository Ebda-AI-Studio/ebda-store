/**
 * A small shared list of everyday Egyptian words that merchants and the AI search words often miss (Ruling SEARCH-SYN-1).
 * Evidence (live audit 2026-12-07): «دبلة» and «غويشة» found nothing on a jewellery store although the store sells rings and
 * bangles; the AI words are written once per product by a model and are not deterministic (one of two bracelets got «eswera», the
 * other did not). A word here is looked up at QUERY time and its synonyms are searched beside it: nothing is stored, so a
 * merchant's own words are never touched (NEVER-OVERWRITE-1) and a new word helps every store at once.
 *
 * Keys and values are written the way a shopper types (unfolded is fine: both sides are folded here). Keep it SMALL and
 * unambiguous: a word with a second common meaning (عين, بنت) does not belong. Add a word only with a failing query behind it.
 * Values are the standard words a product NAME is likely to carry; a value may be several words (they are ANDed). Matching is by
 * SUBSTRING, so an English value shorter than 5 letters is left out (`ring` is inside `earrings`, `phone` inside `headphones`).
 */
import { normalizeArabicSearch } from './arabic-normalize';

const RAW: Record<string, string[]> = {
  // jewellery
  دبلة: ['خاتم'],
  دبلتين: ['خاتم'],
  محبس: ['خاتم'],
  غويشة: ['أسورة', 'سوار', 'bangle', 'bracelet'],
  غوايش: ['أسورة', 'سوار', 'bangle', 'bracelet'],
  سنسال: ['سلسلة', 'قلادة', 'chain', 'necklace'],
  سلسال: ['سلسلة', 'قلادة', 'chain', 'necklace'],
  دلاية: ['قلادة', 'سلسلة', 'pendant'],
  // fashion
  طرحة: ['حجاب', 'وشاح', 'إيشارب', 'scarf'],
  ايشارب: ['وشاح', 'حجاب', 'scarf'],
  استول: ['وشاح', 'شال', 'scarf'],
  برنيطة: ['قبعة'],
  جزمة: ['حذاء'],
  كوتشي: ['حذاء رياضي', 'sneaker'],
  شبشب: ['صندل', 'نعال', 'slipper'],
  بنطلون: ['trousers'],
  بيجامة: ['منامة', 'pajama'],
  شنطة: ['حقيبة'],
  جاكيت: ['سترة', 'jacket'],
  فانلة: ['تيشيرت', 'قميص'],
  سويتر: ['بلوفر', 'sweater'],
  كارديجان: ['سترة صوف', 'cardigan'],
  لبس: ['ملابس', 'clothes'],
  هدوم: ['ملابس', 'clothes'],
  // electronics
  موبايل: ['هاتف', 'جوال', 'mobile'],
  تليفون: ['هاتف', 'جوال', 'mobile'],
  تلفزيون: ['شاشة', 'تلفاز'],
  تلفزيونات: ['شاشة', 'تلفاز'],
  سماعة: ['headphone', 'earphone'],
  شاحن: ['charger'],
  دفاية: ['مدفأة', 'heater'],
  // food
  عيش: ['خبز', 'bread'],
  فراخ: ['دجاج', 'chicken'],
  رز: ['أرز'],
  لبن: ['حليب'],
  جبنة: ['جبن', 'cheese'],
  سمنة: ['سمن'],
  لحمة: ['لحم'],
  بطاطس: ['بطاطا', 'potato'],
  // beauty and home
  برفان: ['عطر', 'perfume'],
  روج: ['أحمر شفاه', 'lipstick'],
  مناكير: ['طلاء أظافر'],
  مكياج: ['makeup'],
  كوباية: ['كوب'],
  طبق: ['صحن'],
  بطانية: ['blanket', 'لحاف'],
  ملاية: ['شرشف'],
};

const MAP = new Map<string, string[]>();
for (const [k, v] of Object.entries(RAW)) {
  const key = normalizeArabicSearch(k);
  MAP.set(key, [...new Set(v.map(x => normalizeArabicSearch(x)))]);
}

/** Synonyms of one FOLDED query word (empty when none). The word itself is not included. */
export function egyptianSynonyms(foldedToken: string): string[] {
  return MAP.get(foldedToken) ?? [];
}

/** The folded keys, for tests. */
// pq-allow(unused-export): test seam, imported by packages/shared/src/search/__tests__/franco-query.test.ts
export function egyptianSynonymKeys(): string[] {
  return [...MAP.keys()];
}
