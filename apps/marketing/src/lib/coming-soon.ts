import { BRAND } from '@ebda/shared/brand';
import type { Locale } from './site';

/**
 * The COMING SOON product cards in the studio home's Products area and the Products menu: only Ebda CRM and Ebda ERP (Ahmad 2026-11-10,
 * Ruling COMING-SOON-CRM-ERP-1; 2026-11-11 public-copy rule: nothing else is ever announced as coming). Always shown (the old
 * flag is gone, Ruling MKT-1130-SERVICES-1). A card only offers "notify me": the <label>.ebda.app coming-soon pages stay live (Ruling
 * SUBDOMAIN-SOON-2) but are never linked as "visit" (Ruling COMING-SOON-NO-VISIT-1). Plain descriptions only; no dates, prices or promises.
 */
export type ComingSoonId = 'crm' | 'erp';
export type ComingSoon = {
  id: ComingSoonId;
  name: string;
  /** one short line for the nav menu */
  short: string;
  blurb: string;
  facts: string[];
};

const COPY = {
  ar: {
    label: 'قريبًا',
    notify: 'عرّفني أول ما يجهز',
    items: {
      crm: {
        blurb:
          'برنامج لإدارة عملائك: العملاء والعملاء المحتملين والمتابعات في مكان واحد، للتجار والفرق في مصر، ومربوط بابدأ ستور وابدأ شات.',
        facts: [
          'كل عملائك وبياناتهم في مكان واحد',
          'العملاء المحتملين ووصل كل واحد فيهم لفين',
          'المتابعات مع كل عميل في مكانها',
          'مربوط بطلبات ابدأ ستور ومحادثات ابدأ شات',
        ],
      },
      erp: {
        blurb:
          'برنامج لإدارة شغلك من جوه: المخزون والمشتريات وأساسيات الحسابات والفروع في مكان واحد، ومربوط بابدأ ستور.',
        facts: [
          'المخزون في كل فروعك',
          'المشتريات والموردين',
          'أساسيات الحسابات',
          'مربوط بمنتجات وطلبات ابدأ ستور',
        ],
      },
    },
  },
  en: {
    label: 'Coming soon',
    notify: 'Tell me when it is ready',
    items: {
      crm: {
        blurb:
          'A product for managing your customers: customers, leads and follow-ups in one place, for Egyptian merchants and teams, connected to Ebda Store and Ebda Chat.',
        facts: [
          'All your customers and their details in one place',
          'Leads and where each one stands',
          'Follow-ups with every customer, kept in one place',
          'Connected to Ebda Store orders and Ebda Chat conversations',
        ],
      },
      erp: {
        blurb:
          'A product for running the back office: inventory, purchasing, accounting basics and branches in one place, connected to Ebda Store.',
        facts: [
          'Inventory across your branches',
          'Purchasing and suppliers',
          'Accounting basics',
          'Connected to Ebda Store products and orders',
        ],
      },
    },
  },
} as const;

export const comingSoonLabels = (locale: Locale) => ({
  label: COPY[locale].label,
  notify: COPY[locale].notify,
});

/** The cards to show for a locale. */
export function comingSoonItems(locale: Locale): ComingSoon[] {
  const ids: ComingSoonId[] = ['crm', 'erp'];
  return ids.map(id => {
    const b = BRAND.comingProducts.find(p => p.id === id)!;
    return {
      id,
      name: locale === 'ar' ? b.nameAr : b.nameEn,
      short: locale === 'ar' ? b.shortAr : b.shortEn,
      ...COPY[locale].items[id],
      facts: [...COPY[locale].items[id].facts],
    };
  });
}
