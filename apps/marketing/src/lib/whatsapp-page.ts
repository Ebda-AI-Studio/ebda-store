import {
  BRAND,
  WHATSAPP_YEARLY_MONTHS_PAID,
  whatsappPackageName,
  type WhatsAppBasePackageId,
} from '@ebda/shared/brand';
import { PLANS } from './plans';
import type { Locale } from './site';

/**
 * Copy of the Ebda Chat product page (/whatsapp, /en/whatsapp). The sections below the hero name only what the program register
 * records as proven in production: the owner assistant (sales summary, top products, a coupon behind a confirm card, how-to answers), the
 * one account, and the packages. The hero line is Ahmad's (Ruling WA-COPY-1). Package prices, seats and AI replies are NOT typed here: the
 * pricing section reads WHATSAPP_PACKAGES (Ruling WA-PRICE-1), and the copy below only supplies labels.
 */
export interface WhatsAppPage {
  meta: { title: string; desc: string };
  h1: string;
  lead: string;
  ctaStart: string;
  facts: { from: string; perMonth: string; account: [string, string]; langs: [string, string] };
  /** The assistant's own screen, an example with made-up figures (said on the page). */
  screen: {
    label: string;
    title: string;
    q1: string;
    a1: string;
    rows: [string, string][];
    q2: string;
    a2: string;
    note: string;
  };
  askH: string;
  ask: { q: string; a: string }[];
  coupon: {
    h: string;
    p: string;
    label: string;
    q: string;
    title: string;
    rows: [string, string][];
    yes: string;
    no: string;
    note: string;
  };
  accountH: string;
  account: { t: string; p: string }[];
  /** The packages section: every number comes from WHATSAPP_PACKAGES, never from these strings (WA-PRICE-1). */
  pricing: WhatsAppPricingCopy;
  faqH: string;
  faq: { q: string; a: string }[];
  /** Said while a merchant cannot connect a number (CHAT-OPENS-SOON-1222, CHAT_SELF_START is false). */
  soon: { line: string; closeH: string };
  closeH: string;
  closeP: string;
  /** The closing line while the buttons open our WhatsApp (CHAT_SELF_START is false). */
  closePMessage: string;
  helpLink: string;
  /** The modest cross-link on the home page and /features. */
  teaser: { h: string; p: string; cta: string };
}

const AR = BRAND.productWhatsapp.nameAr;
const EN = BRAND.productWhatsapp.nameEn;
const STORE_AR = BRAND.product.nameAr;
const STORE_EN = BRAND.product.nameEn;
const STUDIO_AR = BRAND.company.shortNameAr;
const STUDIO_EN = BRAND.company.shortNameEn;
/** The plan that carries the Ebda Chat Store package (WA-PKG-1), named from the plan catalogue. */
const BIZ = PLANS.find(p => p.id === 'business')!.name;

export interface WhatsAppPricingCopy {
  title: string;
  lead: string;
  perMonth: string;
  perYear: string;
  monthly: string;
  yearly: string;
  intervalLabel: string;
  /** The yearly saving, as a percent derived from the months paid for twelve. */
  saveNote: (percent: number) => string;
  /** Under the cards: Meta's fees are separate. */
  metaNote: string;
  names: Record<WhatsAppBasePackageId, { name: string; short: string; tag: string }>;
  /** Plan card CTA; {plan} is the plan name. */
  cta: string;
  /** The store-included card: no price figure, only this line (there is no free plan). */
  includedLabel: string;
  ctaIncluded: string;
  members: (n: number) => string;
  aiCredits: (n: number) => string;
  /** Said only on the packages that include campaigns. */
  campaigns: string;
}

export const WHATSAPP_PAGE: Record<Locale, WhatsAppPage> = {
  ar: {
    meta: {
      title: `${AR}: صندوق واحد لرسايل عملائك على واتساب`,
      desc: `${AR} من ${STUDIO_AR}: صندوق رسايل مشترك لفريقك وتأكيد الطلبات على واتساب، بنفس حساب ${STORE_AR}. هيفتح قريب.`,
    },
    h1: `${AR} — صندوق واحد لرسايل عملائك على واتساب`,
    lead: `فريقك كله بيرد من مكان واحد، والطلبات بتتأكّد على واتساب، ومربوط بمتجرك على ${STORE_AR}. بيشتغل على منصة واتساب للأعمال الرسمية من Meta.`,
    soon: {
      line: 'هيفتح قريب: لسه مينفعش تربط رقم واتساب.',
      closeH: `${AR} هيفتح قريب.`,
    },
    facts: {
      from: 'من',
      perMonth: 'في الشهر',
      account: ['حساب واحد', `لـ ${STORE_AR} و${AR}`],
      langs: ['بلغتين', 'اسأل بالعربي أو الإنجليزي'],
    },
    ctaStart: 'ابدأ دلوقتي',
    screen: {
      label:
        'مثال توضيحي لمساعد صاحب المتجر: سؤال عن مبيعات الشهر وسؤال عن أكتر المنتجات مبيعًا، ورد المساعد بالأرقام',
      title: 'المساعد',
      q1: 'بعت بكام الشهر ده؟',
      a1: 'ده ملخص الشهر ده:',
      rows: [
        ['المبيعات', '18,400 ج.م'],
        ['الطلبات', '23'],
        ['متوسط الطلب', '800 ج.م'],
      ],
      q2: 'وإيه أكتر منتج اتباع؟',
      a2: 'خاتم سادة، اتباع منه 9 قطع.',
      note: 'مثال توضيحي، والأرقام مش من متجر حقيقي.',
    },
    askH: 'اسأل عن متجرك بكلامك العادي.',
    ask: [
      {
        q: 'بعت بكام الشهر ده؟',
        a: 'بيقولك المبيعات وعدد الطلبات ومتوسط الطلب من أرقام متجرك، وبيوضّح المرتجعات.',
      },
      {
        q: 'إيه أكتر منتجات بتتباع؟',
        a: 'بيرتّبلك المنتجات الأكتر مبيعًا، ومع كل منتج الكمية والمبلغ.',
      },
      { q: 'اعمل لي كوبون خصم 10%', a: 'بيجهّز الكوبون ويعرضه عليك، ومش بيعمله غير لما توافق.' },
      { q: 'إزاي أضيف حد لفريقي؟', a: 'بيشرحلك الخطوات من مركز المساعدة.' },
    ],
    coupon: {
      h: 'الكوبون مش بيتعمل غير لما توافق.',
      p: 'اطلبه بجملة واحدة. المساعد بيعرض عليك الكود والخصم والمدة، وإنت اللي بتأكّد. لو رفضت، مفيش حاجة بتتعمل.',
      label: 'مثال توضيحي: كارت تأكيد كوبون خصم 10% لمدة 7 أيام، وعليه زرّين تأكيد وإلغاء',
      q: 'اعمل لي كوبون خصم 10% لمدة أسبوع',
      title: 'تأكيد الكوبون',
      rows: [
        ['الكود', 'SALE10'],
        ['الخصم', '10%'],
        ['المدة', '7 أيام'],
      ],
      yes: 'تأكيد',
      no: 'إلغاء',
      note: 'مثال توضيحي.',
    },
    accountH: 'حساب واحد، بمتجر أو من غير متجر.',
    account: [
      {
        t: `عندك متجر على ${STORE_AR}`,
        p: `لما يفتح، هتوصّل ${AR} من إعدادات المتجر، وتدخل بنفس الحساب وكلمة السر، والمساعد يقرا أرقام متجرك من غير ما تنقلها.`,
      },
      {
        t: 'لسه معندكش متجر',
        p: `سيب لنا بياناتك ونعرّفك أول ما ${AR} يفتح لوحده. أسئلة المبيعات والكوبونات محتاجة متجر على ${STORE_AR}.`,
      },
    ],
    pricing: {
      title: 'باقة على قد شغلك.',
      lead: 'اختار الباقة اللي تناسب فريقك وعدد ردود الذكاء الاصطناعي اللي محتاجها.',
      perMonth: 'في الشهر',
      perYear: 'في السنة',
      monthly: 'شهري',
      yearly: 'سنوي',
      intervalLabel: 'مدة الدفع',
      saveNote: pct => `وفّر ${pct}% لو دفعت سنوي.`,
      metaNote: 'رسوم رسايل Meta منفصلة عن سعر الباقة، ومن غير هامش مننا حاليًا (0%).',
      names: {
        'store-included': {
          name: 'مضمّنة',
          short: 'مضمّنة',
          tag: `مع باقة ${BIZ.ar}`,
        },
        starter: {
          name: whatsappPackageName('starter', 'ar'),
          short: whatsappPackageName('starter', 'ar'),
          tag: 'لأول فريق',
        },
        growth: {
          name: whatsappPackageName('growth', 'ar'),
          short: whatsappPackageName('growth', 'ar'),
          tag: 'لفريق بيكبر',
        },
        pro: {
          name: whatsappPackageName('pro', 'ar'),
          short: whatsappPackageName('pro', 'ar'),
          tag: 'لفريق كبير',
        },
      },
      cta: 'ابدأ بباقة {plan}',
      includedLabel: `مضمّنة مع ${STORE_AR} ${BIZ.ar}`,
      ctaIncluded: `شوف أسعار ${STORE_AR}`,
      members: n => (n === 2 ? 'عضوين في الفريق' : `${n} ${n <= 10 ? 'أعضاء' : 'عضو'} في الفريق`),
      campaigns: 'حملات واتساب',
      aiCredits: n => `${n.toLocaleString('en-US')} رد بالذكاء الاصطناعي في الشهر`,
    },
    faqH: 'أسئلة شائعة',
    faq: [
      {
        q: 'المساعد بيجيب الأرقام منين؟',
        a: `من متجرك على ${STORE_AR}: الطلبات والمبيعات والمنتجات المسجّلة فيه.`,
      },
      {
        q: 'ممكن المساعد يعمل كوبون من غير ما أعرف؟',
        a: 'لأ. بيعرض عليك الكوبون الأول، ومش بيتعمل غير لما تدوس تأكيد.',
      },
      {
        q: `هل ${AR} تبع واتساب؟`,
        a: `لأ، ${AR} منتج من ${STUDIO_AR}، وبيشتغل على منصة واتساب للأعمال الرسمية من Meta.`,
      },
      {
        q: 'بيفهم إنجليزي كمان؟',
        a: 'أيوه. اسأله بالعربي أو الإنجليزي، وهو بيرد بنفس اللغة.',
      },
    ],
    closeH: 'اسأل متجرك أول سؤال.',
    closeP: `سجّل بحساب ${STUDIO_AR} وابدأ.`,
    closePMessage: 'سيب لنا بياناتك ونعرّفك أول ما يفتح.',
    helpLink: 'شوف خطوات الإعداد في مركز المساعدة',
    teaser: {
      h: AR,
      p: `عملاؤك بيكلّموك على واتساب؟ ${AR} هيجمّع المحادثات في مكان واحد، وطلبات العميل من متجرك تظهر وإنت بترد عليه. هيفتح قريب.`,
      cta: `تعرّف على ${AR}`,
    },
  },
  en: {
    meta: {
      title: `${EN}: One shared inbox for your customers on WhatsApp`,
      desc: `${EN} by ${STUDIO_EN}: a shared inbox for your team and order confirmation on WhatsApp, with your ${STORE_EN} account. Opens soon.`,
    },
    h1: `${EN} — one shared inbox for your customers on WhatsApp`,
    lead: `Your whole team replies from one place and orders are confirmed on WhatsApp, linked to ${STORE_EN}. Works with the WhatsApp Business Platform.`,
    soon: {
      line: 'Opens soon: you cannot connect a WhatsApp number yet.',
      closeH: `${EN} opens soon.`,
    },
    facts: {
      from: 'From',
      perMonth: 'a month',
      account: ['One account', `for ${STORE_EN} and ${EN}`],
      langs: ['Bilingual', 'ask in Arabic or English'],
    },
    ctaStart: 'Start now',
    screen: {
      label:
        'Illustrative example of the owner’s assistant: a question about this month’s sales and one about the best seller, answered with figures',
      title: 'Assistant',
      q1: 'How much did I sell this month?',
      a1: 'Here is this month so far:',
      rows: [
        ['Sales', 'EGP 18,400'],
        ['Orders', '23'],
        ['Average order', 'EGP 800'],
      ],
      q2: 'And what sold the most?',
      a2: 'Plain band ring, 9 pieces sold.',
      note: 'An illustrative example. The figures are not from a real shop.',
    },
    askH: 'Ask about your shop in plain words.',
    ask: [
      {
        q: 'How much did I sell this month?',
        a: 'It gives your sales, number of orders and average order from your shop’s own figures, and states the refunds.',
      },
      {
        q: 'What are my best sellers?',
        a: 'It ranks your best-selling products, each with the quantity and the amount.',
      },
      {
        q: 'Make me a 10% coupon',
        a: 'It prepares the coupon and shows it to you. Nothing is created until you agree.',
      },
      { q: 'How do I add someone to my team?', a: 'It explains the steps from the help centre.' },
    ],
    coupon: {
      h: 'No coupon is created until you agree.',
      p: 'Ask for it in one sentence. The assistant shows you the code, the discount and how long it lasts, and you confirm. If you decline, nothing happens.',
      label:
        'Illustrative example: a card to confirm a 10% coupon for 7 days, with a confirm and a cancel button',
      q: 'Make me a 10% coupon for a week',
      title: 'Confirm the coupon',
      rows: [
        ['Code', 'SALE10'],
        ['Discount', '10%'],
        ['Lasts', '7 days'],
      ],
      yes: 'Confirm',
      no: 'Cancel',
      note: 'An illustrative example.',
    },
    accountH: 'One account, with or without a shop.',
    account: [
      {
        t: `You have a shop on ${STORE_EN}`,
        p: `When it opens, you will connect ${EN} from the shop’s settings with the same account and password, and the assistant will read your shop’s figures.`,
      },
      {
        t: 'You have no shop yet',
        p: `Leave us your details and we will tell you when ${EN} opens on its own. Questions about sales and coupons need a shop on ${STORE_EN}.`,
      },
    ],
    pricing: {
      title: 'A package that fits your work.',
      lead: 'Pick the package that fits your team and the number of AI replies you need.',
      perMonth: 'a month',
      perYear: 'a year',
      monthly: 'Monthly',
      yearly: 'Yearly',
      intervalLabel: 'Billing period',
      saveNote: pct => `Save ${pct}% when you pay yearly.`,
      metaNote:
        "Meta's message fees are separate from the package price, with 0% margin from us at the moment.",
      names: {
        'store-included': {
          name: 'Included',
          short: 'Included',
          tag: `With the ${BIZ.en} plan`,
        },
        starter: {
          name: whatsappPackageName('starter', 'en'),
          short: whatsappPackageName('starter', 'en'),
          tag: 'For a first team',
        },
        growth: {
          name: whatsappPackageName('growth', 'en'),
          short: whatsappPackageName('growth', 'en'),
          tag: 'For a growing team',
        },
        pro: {
          name: whatsappPackageName('pro', 'en'),
          short: whatsappPackageName('pro', 'en'),
          tag: 'For a large team',
        },
      },
      cta: 'Start with {plan}',
      includedLabel: `Included with ${STORE_EN} ${BIZ.en}`,
      ctaIncluded: `See ${STORE_EN} pricing`,
      members: n => `${n} team members`,
      campaigns: 'WhatsApp campaigns',
      aiCredits: n => `${n.toLocaleString('en-US')} AI replies a month`,
    },
    faqH: 'Questions',
    faq: [
      {
        q: 'Where do the figures come from?',
        a: `From your shop on ${STORE_EN}: the orders, sales and products recorded there.`,
      },
      {
        q: 'Can the assistant create a coupon without me knowing?',
        a: 'No. It shows you the coupon first, and creates it only after you press confirm.',
      },
      {
        q: `Is ${EN} part of WhatsApp?`,
        a: `No. ${EN} is a product of ${STUDIO_EN}, built on Meta's official WhatsApp Business Platform.`,
      },
      {
        q: 'Does it understand Arabic too?',
        a: 'Yes. Ask in Arabic or English, and it answers in the same language.',
      },
    ],
    closeH: 'Ask your shop the first question.',
    closeP: `Sign up with your ${STUDIO_EN} account and start.`,
    closePMessage: 'Leave us your details and we will tell you when it opens.',
    helpLink: 'See the setup guides in the help centre',
    teaser: {
      h: EN,
      p: `Do your customers message you on WhatsApp? ${EN} will keep the conversations in one place, and show the customer’s orders from your store while you reply. Opens soon.`,
      cta: `Meet ${EN}`,
    },
  },
};

/** The WhatsApp app (LAUNCH-SUITE-1). */
/** The yearly saving in percent (9 months paid for 12 = 25%). */
export const WHATSAPP_YEARLY_SAVING_PCT = Math.round((1 - WHATSAPP_YEARLY_MONTHS_PAID / 12) * 100);

export const WHATSAPP_APP_URL = `https://${BRAND.hosts.chat}`;
