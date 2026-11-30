import type { JourneyStep } from '../components/Journey';
import type { Locale } from './site';
import type { VerticalSlug } from './verticals';

/**
 * The hero of each /for/<vertical> page: one order, told as the five steps Ebda Store + Ebda Chat take (design v2.1 "System journey").
 * Written per vertical so the page shows the buyer's own day, not a screenshot of a demo store. Arabic uses Western digits (digits-1-western-only).
 * `state` names the product that does the step; every step is something the product does today (chat answer, order, InstaPay check, shipping).
 */
const S = {
  ar: { chat: 'واتساب', reply: 'ابدأ شات', order: 'ابدأ ستور', pay: 'إنستاباي', ship: 'الشحن' },
  en: {
    chat: 'WhatsApp',
    reply: 'Ebda Chat',
    order: 'Ebda Store',
    pay: 'InstaPay',
    ship: 'Shipping',
  },
} as const;

type Texts = readonly [string, string, string, string, string];
const TEXTS: Record<VerticalSlug, Record<Locale, Texts>> = {
  jewellery: {
    ar: [
      'عميلة سألت على واتساب عن خاتم عيار 18',
      'ابدأ شات رد بالسعر الحالي للدهب',
      'الطلب نزل في ابدأ ستور',
      'اتأكدنا من تحويل إنستاباي',
      'اتشحن في علبة هدية',
    ],
    en: [
      'A customer asked on WhatsApp about an 18k ring',
      'Ebda Chat replied with today’s gold price',
      'The order landed in Ebda Store',
      'We checked the InstaPay transfer',
      'It shipped in a gift box',
    ],
  },
  fashion: {
    ar: [
      'عميلة بعتت صورة فستان على واتساب وسألت على المقاس',
      'ابدأ شات رد بالمقاسات المتاحة واللون',
      'الطلب نزل في ابدأ ستور',
      'اتأكدنا من تحويل إنستاباي',
      'الأوردر اتشحن مع كارت شكر',
    ],
    en: [
      'A customer sent a dress photo on WhatsApp and asked for her size',
      'Ebda Chat replied with the sizes and colours in stock',
      'The order landed in Ebda Store',
      'We checked the InstaPay transfer',
      'It shipped with a thank-you card',
    ],
  },
  electronics: {
    ar: [
      'عميل سأل على واتساب هل السماعة متاحة',
      'ابدأ شات رد بالمخزون والضمان',
      'الطلب نزل في ابدأ ستور',
      'اتأكدنا من تحويل إنستاباي',
      'اتشحن مع رقم الضمان',
    ],
    en: [
      'A customer asked on WhatsApp if the headphones are in stock',
      'Ebda Chat replied with stock and warranty',
      'The order landed in Ebda Store',
      'We checked the InstaPay transfer',
      'It shipped with the warranty number',
    ],
  },
  beauty: {
    ar: [
      'عميلة سألت على واتساب عن سيروم لبشرة حساسة',
      'ابدأ شات رد بالمكوّنات والروتين المناسب',
      'الطلب نزل في ابدأ ستور',
      'اتأكدنا من تحويل إنستاباي',
      'اتشحن في كيس مقفول',
    ],
    en: [
      'A customer asked on WhatsApp about a serum for sensitive skin',
      'Ebda Chat replied with the ingredients and a routine',
      'The order landed in Ebda Store',
      'We checked the InstaPay transfer',
      'It shipped in a sealed bag',
    ],
  },
  food: {
    ar: [
      'عميلة سألت على واتساب عن صينية محشي لـ 6 أفراد',
      'ابدأ شات رد بالسعر وميعاد التجهيز',
      'الطلب نزل في ابدأ ستور',
      'اتأكدنا من تحويل إنستاباي',
      'وصل ساخن في ميعاده',
    ],
    en: [
      'A customer asked on WhatsApp about a stuffed-vine-leaves tray for 6',
      'Ebda Chat replied with the price and the prep time',
      'The order landed in Ebda Store',
      'We checked the InstaPay transfer',
      'It arrived hot, on time',
    ],
  },
};

const ICONS = ['chat', 'spark', 'bag', 'card', 'box'] as const;

export function verticalJourney(slug: VerticalSlug, locale: Locale): JourneyStep[] {
  const s = S[locale];
  const states = [s.chat, s.reply, s.order, s.pay, s.ship];
  return TEXTS[slug][locale].map((text, i) => ({ icon: ICONS[i]!, text, state: states[i]! }));
}

/** One sample product per vertical for the look cards (illustrative; the price is a sample, not an offer). */
export const SAMPLE_PRODUCT: Record<VerticalSlug, { name: Record<Locale, string>; price: number }> =
  {
    jewellery: { name: { ar: 'خاتم سوليتير', en: 'Solitaire ring' }, price: 32000 },
    fashion: { name: { ar: 'فستان كتان', en: 'Linen dress' }, price: 1450 },
    electronics: { name: { ar: 'سماعة لاسلكية', en: 'Wireless headphones' }, price: 2300 },
    beauty: { name: { ar: 'سيروم فيتامين سي', en: 'Vitamin C serum' }, price: 650 },
    food: { name: { ar: 'صينية محشي', en: 'Stuffed vine leaves tray' }, price: 480 },
  };
