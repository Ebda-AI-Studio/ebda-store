import type { JourneyStep } from '../components/Journey';
import type { Locale } from './site';

/** The home hero (design v2.1 "System journey"; a hero is never a demo-store screenshot): one order across Ebda Chat and Ebda Store. Western digits. */
const COPY = {
  ar: {
    label: 'رحلة طلب واحد من السؤال للشحن',
    steps: [
      ['عميل سأل على واتساب عن منتج وسعره', 'واتساب'],
      ['ابدأ شات رد بالسعر والمتاح في المخزون', 'ابدأ شات'],
      ['الطلب نزل في ابدأ ستور', 'ابدأ ستور'],
      ['اتأكدنا من تحويل إنستاباي', 'إنستاباي'],
      ['الأوردر اتشحن ورقم التتبع وصل للعميل', 'الشحن'],
    ],
  },
  en: {
    label: 'One order, from the question to the shipment',
    steps: [
      ['A customer asked on WhatsApp about a product and its price', 'WhatsApp'],
      ['Ebda Chat replied with the price and what is in stock', 'Ebda Chat'],
      ['The order landed in Ebda Store', 'Ebda Store'],
      ['We checked the InstaPay transfer', 'InstaPay'],
      ['It shipped and the tracking number reached the customer', 'Shipping'],
    ],
  },
} as const;
const ICONS = ['chat', 'spark', 'bag', 'card', 'truck'] as const;

export function studioJourney(locale: Locale): { label: string; steps: JourneyStep[] } {
  const c = COPY[locale];
  return {
    label: c.label,
    steps: c.steps.map(([text, state], i) => ({ icon: ICONS[i]!, text, state })),
  };
}
