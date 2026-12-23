import { whatsappUrl } from '@ebda/shared/brand';
import { TRIAL_LENGTH_DAYS, UNPAID_PAUSE_DAYS } from '@ebda/shared';
import type { CompareSlug, ForSlug, Locale } from './site';

/**
 * Free setup and moving help (Ruling OFFICE-AND-FREE-SETUP-1), and the ready WhatsApp message that names the page it came from, so the
 * chats can be counted by page. `pricing` and `faq` are places on the home page.
 */
const FOR_NAMES: Record<ForSlug, Record<Locale, string>> = {
  fashion: { ar: 'صفحة متاجر الأزياء', en: 'the fashion page' },
  electronics: { ar: 'صفحة متاجر الإلكترونيات', en: 'the electronics page' },
  beauty: { ar: 'صفحة متاجر الجمال', en: 'the beauty page' },
  food: { ar: 'صفحة متاجر الأكل', en: 'the food page' },
  jewellery: { ar: 'صفحة متاجر المجوهرات', en: 'the jewellery page' },
};
/** Typed here, not read from compare.ts: that file is 49 KB and this one is imported by content.ts. */
const RIVALS: Record<CompareSlug, string> = {
  zid: 'Zid',
  shopify: 'Shopify',
  wuilt: 'Wuilt',
  youcan: 'YouCan',
  easyorders: 'EasyOrders',
  expandcart: 'ExpandCart',
};
const PLACES: Record<string, Record<Locale, string>> = {
  '': { ar: 'الصفحة الرئيسية', en: 'the home page' },
  pricing: { ar: 'الأسعار', en: 'the prices' },
  faq: { ar: 'الأسئلة', en: 'the questions' },
  features: { ar: 'صفحة المميزات', en: 'the features page' },
  compare: { ar: 'صفحة المقارنات', en: 'the comparisons page' },
  whatsapp: { ar: 'صفحة ابدأ شات', en: 'the Ebda Chat page' },
  about: { ar: 'صفحة عن الاستوديو', en: 'the about page' },
  contact: { ar: 'صفحة التواصل', en: 'the contact page' },
  support: { ar: 'صفحة الدعم', en: 'the support page' },
};

/** The page's name as the message says it; a page without its own name is "the site". */
function placeName(place: string, locale: Locale): string {
  const [group, slug] = place.split('/');
  if (group === 'for' && slug && slug in FOR_NAMES) return FOR_NAMES[slug as ForSlug][locale];
  if (group === 'compare' && slug && slug in RIVALS) {
    const name = RIVALS[slug as CompareSlug];
    return locale === 'ar' ? `صفحة المقارنة مع ${name}` : `the ${name} comparison page`;
  }
  return PLACES[place]?.[locale] ?? (locale === 'ar' ? 'الموقع' : 'the site');
}

/** Our WhatsApp, with a ready message asking for setup help. */
export const setupHelpUrl = (locale: Locale, place: string) =>
  whatsappUrl(
    locale === 'ar'
      ? `أهلًا، عايز أجهّز متجري على ابدأ ستور. (من ${placeName(place, locale)})`
      : `Hi, I'd like help setting up my Ebda Store. (from ${placeName(place, locale)})`
  );

/** Our WhatsApp, with a ready message for any other question. */
export const questionUrl = (locale: Locale, place: string) =>
  whatsappUrl(
    locale === 'ar'
      ? `أهلًا، عندي سؤال. (من ${placeName(place, locale)})`
      : `Hi, I have a question. (from ${placeName(place, locale)})`
  );

export const SETUP_HELP: Record<Locale, { text: string; link: string }> = {
  ar: {
    text: 'محتاج مساعدة؟ تجهيز متجرك ونقل منتجاتك ببلاش.',
    link: 'كلّمنا على واتساب ونظبطها معاك',
  },
  en: {
    text: 'Need a hand? Help with setting up your store and moving your products is free.',
    link: 'Message us on WhatsApp and we do it with you',
  },
};

/**
 * What happens on day 15, for someone who has not signed up yet. The rule is the billing code's (apps/api/src/services/billing/period.ts);
 * tests/unit/marketing-book-audit.test.tsx compares the two numbers with it. There is no free plan to fall back on.
 * TRIAL_DAYS and PAUSE_DAYS are packages/shared/src/trial-end.ts (TRIAL_LENGTH_DAYS, UNPAID_PAUSE_DAYS): the same numbers the trial email and
 * the billing page print, so a change of the rule changes every place at once (row 3273).
 */
const TRIAL_DAYS = TRIAL_LENGTH_DAYS;
const PAUSE_DAYS = UNPAID_PAUSE_DAYS;
export const DAY_15: Record<Locale, { q: string; lines: readonly string[]; short: string }> = {
  ar: {
    q: `إيه اللي بيحصل بعد الـ${TRIAL_DAYS} يوم؟`,
    lines: [
      `أول ${TRIAL_DAYS} يوم ببلاش على باقة النمو، أيًا كانت الباقة اللي اخترتها، والتسجيل من غير كارت.`,
      'قبل ما تنشر متجرك، بتختار هتدفع الاشتراك إزاي بعد التجربة.',
      `في يوم ${TRIAL_DAYS + 1} بييجي ميعاد دفع باقتك. لو بتدفع بإنستاباي والدفع ما اتأكدش خلال ${PAUSE_DAYS} أيام، متجرك بيقف مؤقتًا، ومنتجاتك وطلباتك بتفضل محفوظة.`,
    ],
    short: `أول ${TRIAL_DAYS} يوم ببلاش، والتسجيل من غير كارت. بعدها بتدفع الباقة اللي اخترتها عشان متجرك يكمّل.`,
  },
  en: {
    q: `What happens after the ${TRIAL_DAYS} days?`,
    lines: [
      `Your first ${TRIAL_DAYS} days are free on the Growth plan, whichever plan you pick, and you sign up without a card.`,
      'Before you publish your store, you choose how you will pay for your plan after the trial.',
      `On day ${TRIAL_DAYS + 1} the payment for your plan is due. If you pay by InstaPay and the payment is not confirmed within ${PAUSE_DAYS} days, your store is paused. Your products and orders are kept.`,
    ],
    short: `Your first ${TRIAL_DAYS} days are free, and you sign up without a card. After that, you pay for the plan you picked to keep your store running.`,
  },
};
