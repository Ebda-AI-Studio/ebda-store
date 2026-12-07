import { BRAND } from '@ebda/shared/brand';
import { FACTS } from '@ebda/shared/facts';
import { egp } from './demo-stores';
import { PLANS } from './plans';
import type { Locale } from './site';

/**
 * Copy of the Ebda AI Studio home (`/`, `/en`), Rulings MKT-HOME-1 and BRAND-TECH-1. Store-first (Ahmad 2026-12-07: "make sure the ebda
 * store is finished first as a whole than ebda chat"): one message, one action, early proof, the price, help to start, then Ebda Chat as
 * the second product. Product names come from BRAND, the trial length from the shared facts module (CONTENT-ONE-SOURCE-1) and the prices
 * from the plan catalogue, never typed here. Only products that are live are listed (BRAND-ARCH-1); Ebda CRM and Ebda ERP are one quiet
 * line (Ruling COMING-SOON-CRM-ERP-1). Company services live on the company site only (MKT-1130-SERVICES-1, DOMAINS-1130).
 */
export interface StudioHome {
  meta: { title: string; desc: string };
  h1: string;
  lead: string;
  /** The three facts under the hero CTA, as a hairline strip: zero commission first. */
  facts: { k: string; v: string }[];
  /** The one secondary link under the primary CTA: jumps to the proof. */
  heroHow: string;
  /** Under the CTA: the setup and moving help is free (OFFICE-AND-FREE-SETUP-1); links to the help section. */
  heroHelp: string;
  store: { cta: string };
  /** "See it working": one example order, then two parts of the real product. */
  how: {
    h: string;
    lead: string;
    steps: [string, string][];
    /** Under the two product visuals: they use example names and numbers. */
    example: string;
    /** The small visible tag on every example frame. */
    tag: string;
    /** The hero storefront: an example store on a phone (drawn in HTML, never a screenshot). */
    storefront: {
      label: string;
      product: string;
      order: string;
      pay: string;
      caption: string;
    };
    /** What the customer sees after ordering and choosing InstaPay (the same example order as the receipt). */
    pay: {
      label: string;
      who: string;
      title: string;
      amount: string;
      order: string;
      hint: string;
      action: string;
    };
    /** What the merchant sees for that same order. */
    receiptWho: string;
    receipt: {
      label: string;
      title: string;
      order: string;
      amount: string;
      receiver: string;
      receiverOk: string;
      status: string;
      action: string;
      caption: string;
    };
  };
  /** The price: three plans in one row each, then where the full comparison is. */
  plans: { h: string; lead: string; perMonth: string; more: string };
  /** The AI band beside the example timeline (illustrative). */
  ai: { h: string; p: string };
  /** Help to set up or move products over. */
  help: {
    h: string;
    p: string;
    points: string[];
    whatsapp: string;
    form: string;
  };
  /** Ebda Chat, the second product. */
  chat: { h: string; p: string; points: string[]; more: string };
  /** The one plain link to the company site. */
  company: { p: string; link: string };
  trust: {
    h: string;
    items: { h: string; p: string }[];
    contactCta: string;
    legalLabel: string;
  };
}

const STUDIO_AR = BRAND.company.shortNameAr;
const STUDIO_EN = BRAND.company.shortNameEn;
const STORE_AR = BRAND.product.nameAr;
const STORE_EN = BRAND.product.nameEn;
const CHAT_AR = BRAND.productWhatsapp.nameAr;
const CHAT_EN = BRAND.productWhatsapp.nameEn;

/** The lowest monthly price in the plan catalogue, formatted ("1,490"), for the hero strip. */
const fromPrice = (() => {
  const prices = PLANS.flatMap(p => (p.price ? [p.price.amountMinor / 100] : []));
  return Math.min(...prices).toLocaleString('en-US');
})();
const TRIAL = String(FACTS.trial.days);

export const STUDIO_HOME: Record<Locale, StudioHome> = {
  ar: {
    meta: {
      title: `${STUDIO_AR}: ${STORE_AR} و${CHAT_AR}`,
      desc: `${STORE_AR}: متجرك أونلاين بالعربي في دقايق، بصفر عمولة، ودفع عند الاستلام وإنستاباي. و${CHAT_AR} لرسايل عملائك على واتساب. من ${STUDIO_AR}.`,
    },
    h1: 'افتح متجرك أونلاين في\u00A0دقايق، بصفر عمولة.',
    lead: `${STORE_AR} بيعملك متجر بالعربي بشكل يشبهك. عميلك يطلب ويدفع عند الاستلام أو بإنستاباي، وإنت تشحن.`,
    facts: [
      { k: '0%', v: 'عمولة على طلباتك' },
      { k: TRIAL, v: 'يوم تجربة ببلاش' },
      { k: `من ${fromPrice}`, v: 'جنيه في الشهر' },
    ],
    heroHow: 'شوف إزاي بيشتغل',
    heroHelp: 'وبنجهّز معاك المتجر وننقل منتجاتك ببلاش.',
    store: { cta: 'افتح متجرك' },
    how: {
      h: 'شوف إزاي بيشتغل.',
      lead: 'طلب واحد، من أول منتج ضفته لحد ما اتشحن.',
      steps: [
        ['ضفت منتجك بسعره وصوره', 'المنتج'],
        ['عميلك فتح متجرك وطلب', 'الطلب'],
        ['دفع بإنستاباي ورفع صورة الإيصال', 'الدفع'],
        ['إنت راجعت الإيصال وأكدت الدفع', 'التأكيد'],
        ['شحنت الطلب', 'الشحن'],
      ],
      example: 'نفس الطلب في الشاشتين تحت. مثال توضيحي من جوه المنتج، بأسماء وأرقام تجريبية.',
      tag: 'مثال',
      storefront: {
        label: 'مثال: متجر على الموبايل',
        product: 'دبل دهب',
        order: 'اطلب دلوقتي',
        pay: 'الدفع عند الاستلام أو إنستاباي',
        caption: 'مثال توضيحي لشكل متجر على الموبايل.',
      },
      pay: {
        label: 'مثال: شاشة الدفع بإنستاباي عند العميل',
        who: 'اللي عميلك بيشوفه',
        title: 'الدفع بإنستاباي',
        amount: 'المبلغ المطلوب',
        order: 'رقم الطلب',
        hint: 'حوّل المبلغ بالظبط، وبعدين ارفع صورة الإيصال.',
        action: 'ارفع صورة الإيصال',
      },
      receiptWho: 'اللي إنت بتشوفه',
      receipt: {
        label: 'مثال: إيصال إنستاباي رفعه العميل',
        title: 'إيصال إنستاباي',
        order: 'الطلب',
        amount: 'المبلغ',
        receiver: 'المستلم',
        receiverOk: 'مطابق لحسابك',
        status: 'المبلغ مطابق لمبلغ الطلب',
        action: 'أكّد الدفع',
        caption:
          'الذكاء الاصطناعي بيقرا الإيصال اللي العميل رفعه وينبهك لأي حاجة مش مطابقة. إنت اللي بتأكد.',
      },
    },
    plans: {
      h: 'الأسعار واضحة من الأول.',
      lead: `صفر عمولة على طلباتك في كل الباقات، و${TRIAL} يوم تجربة ببلاش.`,
      perMonth: 'في الشهر',
      more: 'قارن الباقات بالتفصيل',
    },
    ai: {
      h: 'الذكاء الاصطناعي بيساعدك في شغلك اليومي.',
      p: 'بيكتب وصف منتجاتك، وبيترجمها، وبيقرا إيصال إنستاباي اللي العميل رفعه وينبهك لو في حاجة مش مطابقة. إنت بتبيع، وإنت اللي بتأكد.',
    },
    help: {
      h: 'عايز حد يساعدك تبدأ؟',
      p: 'فريقنا بيساعدك تجهّز متجرك وتنقل منتجاتك من متجر تاني لو عندك، وده ببلاش من غير أي شرط على الباقة.',
      points: [
        'تقدر ترفع منتجاتك بنفسك من ملف Shopify، أو من شيت Excel أو CSV.',
        'ولو عايز حد يمسك معاك، قولنا إنت فين دلوقتي وعايز إيه.',
      ],
      whatsapp: 'كلّمنا على واتساب',
      form: 'ابعتلنا طلب مساعدة',
    },
    chat: {
      h: `${CHAT_AR}: رسايل عملائك على واتساب.`,
      p: `صندوق واحد لرسايل عملائك على واتساب، مربوط بطلبات متجرك على ${STORE_AR}. نفس الحساب بيفتح المنتجين.`,
      points: ['صندوق واحد لكل الرسايل', 'مربوط بطلباتك على المتجر', 'نفس الحساب للمنتجين'],
      more: `اعرف أكتر عن ${CHAT_AR}`,
    },
    company: {
      p: 'بتدور على خدمات للشركات؟',
      link: `شوفها على ${FACTS.hosts.company.host}`,
    },
    trust: {
      h: 'شركة مصرية، وبتتكلم معاك بالعربي.',
      items: [
        { h: 'حساب واحد', p: 'بتدخل على ابدأ ستور وابدأ شات بنفس الحساب.' },
        {
          h: 'سياسات مكتوبة',
          p: 'الشروط والخصوصية والاسترجاع موجودة ومفهومة، من غير بنود مستخبية.',
        },
        { h: 'حد بيرد عليك', p: 'إيميل وواتساب ومركز مساعدة، وبنرد على أسئلتك قبل ما تبدأ.' },
      ],
      contactCta: 'كلّمنا',
      legalLabel: 'الشروط والخصوصية',
    },
  },
  en: {
    meta: {
      title: `${STUDIO_EN}: ${STORE_EN} and ${CHAT_EN}`,
      desc: `${STORE_EN}: your online store in Arabic in minutes, with zero commission, cash on delivery and InstaPay. Plus ${CHAT_EN} for WhatsApp. From ${STUDIO_EN}.`,
    },
    h1: 'Open your online store in minutes, with zero commission.',
    lead: `${STORE_EN} builds you a store in Arabic in your own style. Your customer orders and pays on delivery or by InstaPay, and you ship.`,
    facts: [
      { k: '0%', v: 'commission on your orders' },
      { k: TRIAL, v: 'days free to try' },
      { k: `From ${fromPrice}`, v: 'EGP a month' },
    ],
    heroHow: 'See how it works',
    heroHelp: 'We also set up your store and move your products over, free.',
    store: { cta: 'Open your store' },
    how: {
      h: 'See how it works.',
      lead: 'One order, from the first product you add to the shipment.',
      steps: [
        ['You added your product with its price and photos', 'Product'],
        ['Your customer opened your store and ordered', 'Order'],
        ['They paid by InstaPay and uploaded the receipt photo', 'Payment'],
        ['You reviewed the receipt and confirmed the payment', 'Confirmation'],
        ['You shipped the order', 'Shipping'],
      ],
      example:
        'The same order on both screens below. An example from inside the product, with sample names and numbers.',
      tag: 'Example',
      storefront: {
        label: 'Example: a store on a phone',
        product: 'Gold bands',
        order: 'Order now',
        pay: 'Cash on delivery or InstaPay',
        caption: 'An illustrative example of a store on a phone.',
      },
      pay: {
        label: 'Example: the InstaPay payment screen your customer sees',
        who: 'What your customer sees',
        title: 'Pay by InstaPay',
        amount: 'Amount to pay',
        order: 'Order number',
        hint: 'Transfer the exact amount, then upload a photo of the receipt.',
        action: 'Upload receipt photo',
      },
      receiptWho: 'What you see',
      receipt: {
        label: 'Example: an InstaPay receipt a customer uploaded',
        title: 'InstaPay receipt',
        order: 'Order',
        amount: 'Amount',
        receiver: 'Receiver',
        receiverOk: 'Matches your account',
        status: 'The amount matches the order total',
        action: 'Confirm payment',
        caption:
          'The AI reads the receipt the customer uploaded and flags anything that does not match. You are the one who confirms.',
      },
    },
    plans: {
      h: 'Clear prices from the start.',
      lead: `Zero commission on your orders on every plan, and a ${TRIAL}-day free trial.`,
      perMonth: 'a month',
      more: 'Compare the plans in detail',
    },
    ai: {
      h: 'The AI helps with your daily work.',
      p: 'It writes your product descriptions, translates them, and reads the InstaPay receipt a customer uploaded and flags anything that does not match. You sell, and you do the confirming.',
    },
    help: {
      h: 'Want someone to help you start?',
      p: 'Our team helps you set up your store and move your products over from another store if you have one. It is free, with no condition on your plan.',
      points: [
        'You can upload your products yourself from a Shopify export file, or from an Excel or CSV sheet.',
        'And if you want someone to work through it with you, tell us where you are now and what you need.',
      ],
      whatsapp: 'Talk to us on WhatsApp',
      form: 'Send us a help request',
    },
    chat: {
      h: `${CHAT_EN}, for your customers on WhatsApp.`,
      p: `One inbox for your customers' WhatsApp messages, linked to your orders on ${STORE_EN}. The same account opens both products.`,
      points: [
        'One inbox for every message',
        'Linked to your store orders',
        'One account for both',
      ],
      more: `Learn more about ${CHAT_EN}`,
    },
    company: {
      p: 'Looking for services for your company?',
      link: `See them at ${FACTS.hosts.company.host}`,
    },
    trust: {
      h: 'An Egyptian company that speaks your language.',
      items: [
        { h: 'One account', p: 'You sign in to Ebda Store and Ebda Chat with the same account.' },
        {
          h: 'Written policies',
          p: 'Terms, privacy and refunds are published and readable, with no hidden clauses.',
        },
        {
          h: 'Someone answers',
          p: 'Email, WhatsApp and a help centre, and we answer your questions before you start.',
        },
      ],
      contactCta: 'Talk to us',
      legalLabel: 'Terms and privacy',
    },
  },
};

/** The three plans for the home price rows: name, tagline and monthly price in the page's language. */
export function homePlanRows(
  locale: Locale
): { id: string; name: string; tag: string; price: string }[] {
  return PLANS.flatMap(p =>
    p.price
      ? [
          {
            id: p.id,
            name: p.name[locale],
            tag: p.tagline[locale],
            price: egp(locale, p.price.amountMinor / 100),
          },
        ]
      : []
  );
}
