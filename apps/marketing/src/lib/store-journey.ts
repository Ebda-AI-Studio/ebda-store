import { getLook } from '@ebda/shared';
import type { CSSProperties } from 'react';
import type { JourneyStep } from '../components/Journey';
import { DEMO_STORES, type DemoTemplate, type Locale } from './site';

/** The /store hero (design v2.1 "System journey"; a hero is never a demo-store screenshot): opening a store, step by step. Western digits. */
const COPY = {
  ar: {
    label: 'من الفكرة لأول طلب',
    steps: [
      ['اخترت شكل متجرك من الأشكال الجاهزة', 'القوالب'],
      ['رفعت صور منتجاتك والذكاء كتب الوصف وترجمه', 'ابدأ ستور'],
      ['ربطت الكاش وإنستاباي والشحن', 'الدفع والشحن'],
      ['شاركت رابط متجرك على واتساب', 'واتساب'],
      ['أول طلب نزل واتأكد تحويل إنستاباي', 'إنستاباي'],
    ],
  },
  en: {
    label: 'From idea to first order',
    steps: [
      ['You picked a ready look for your store', 'Templates'],
      ['You uploaded photos and the AI wrote and translated the descriptions', 'Ebda Store'],
      ['You connected cash, InstaPay and shipping', 'Payment and shipping'],
      ['You shared your store link on WhatsApp', 'WhatsApp'],
      ['The first order landed and the InstaPay transfer was checked', 'InstaPay'],
    ],
  },
} as const;
const ICONS = ['search', 'spark', 'card', 'chat', 'check'] as const;

export function storeJourney(locale: Locale): { label: string; steps: JourneyStep[] } {
  const c = COPY[locale];
  return {
    label: c.label,
    steps: c.steps.map(([text, state], i) => ({ icon: ICONS[i]!, text, state })),
  };
}

const RADIUS = { none: '0', sm: '4px', md: '8px', lg: '12px', xl: '18px' } as const;
const SAMPLE: Record<DemoTemplate, { name: Record<Locale, string>; price: number }> = {
  dahab: { name: { ar: 'خاتم سوليتير', en: 'Solitaire ring' }, price: 32000 },
  qamar: { name: { ar: 'فستان كتان', en: 'Linen dress' }, price: 1450 },
  souq: { name: { ar: 'سماعة لاسلكية', en: 'Wireless headphones' }, price: 2300 },
  jasmine: { name: { ar: 'سيروم فيتامين سي', en: 'Vitamin C serum' }, price: 650 },
  lamma: { name: { ar: 'صينية محشي', en: 'Stuffed vine leaves tray' }, price: 480 },
};

/** A template card drawn in HTML from the template's first look tokens (colours, radius): no screenshot of a demo store. */
export function templateCard(id: DemoTemplate, locale: Locale) {
  const look = getLook(`${id}.${DEMO_STORES[id].looks[0]}`);
  if (!look) throw new Error(`template ${id}: no first look in the registry`);
  const t = look.tokens;
  return {
    sample: SAMPLE[id],
    style: {
      '--lk-page': t.page,
      '--lk-surface': t.surface,
      '--lk-ink': t.ink,
      '--lk-muted': t.muted,
      '--lk-primary': t.primary,
      '--lk-on': t.onPrimary,
      '--lk-accent': t.accent,
      '--lk-line': t.line,
      '--lk-radius': RADIUS[t.radius],
    } as CSSProperties,
    locale,
  };
}
