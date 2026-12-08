import type { JourneyStep } from '../components/Journey';
import type { Locale } from './site';
import type { VerticalSlug } from './verticals';

/**
 * The hero of each /for/<vertical> page: one order on Ebda Store, in four steps (design v2.1 "System journey"), in the buyer's own words.
 * The Store's path only: what Ebda Chat answers a shopper is not proven live, so no step claims it (book audit 2026-12-08, change 3).
 * Arabic uses Western digits (digits-1-western-only). The page labels the journey as an example.
 */
const S = {
  ar: ['صفحة المنتج', 'الدفع', 'ابدأ ستور', 'الشحن'],
  en: ['Product page', 'Checkout', 'Ebda Store', 'Shipping'],
} as const;

const REST = {
  ar: ['الطلب وصلك بالاسم والعنوان', 'جهّزت الطلب وشحنته'],
  en: ['The order reached you with the name and address', 'You packed the order and shipped it'],
} as const;

const TEXTS: Record<VerticalSlug, Record<Locale, readonly [string, string]>> = {
  jewellery: {
    ar: ['العميلة شافت صور الخاتم والسعر', 'اختارت تدفع بإنستاباي'],
    en: ['She saw the ring’s photos and the price', 'She chose to pay by InstaPay'],
  },
  fashion: {
    ar: ['العميلة شافت المقاس والسعر', 'اختارت الدفع عند الاستلام'],
    en: ['She saw the size and the price', 'She picked cash on delivery'],
  },
  electronics: {
    ar: ['العميل شاف مواصفات السماعة والسعر', 'اختار الدفع عند الاستلام'],
    en: ['He saw the headphones’ details and the price', 'He picked cash on delivery'],
  },
  beauty: {
    ar: ['العميلة قرت مكوّنات السيروم وشافت السعر', 'اختارت الدفع عند الاستلام'],
    en: ['She read the serum’s ingredients and saw the price', 'She picked cash on delivery'],
  },
  food: {
    ar: ['العميلة اختارت صينية محشي من المنيو', 'اختارت الدفع عند الاستلام'],
    en: ['She picked a stuffed-vine-leaves tray from the menu', 'She picked cash on delivery'],
  },
};

const ICONS = ['search', 'card', 'bag', 'box'] as const;

export function verticalJourney(slug: VerticalSlug, locale: Locale): JourneyStep[] {
  return [...TEXTS[slug][locale], ...REST[locale]].map((text, i) => ({
    icon: ICONS[i]!,
    text,
    state: S[locale][i]!,
  }));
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
