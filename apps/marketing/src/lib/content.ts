import { BRAND } from '@ebda/shared/brand';
import {
  LEGAL_POLICIES,
  LEGAL_DOC_KEYS,
  currentLegalVersion,
  formatLegalDate,
} from '@ebda/shared/legal';
import { LEGAL_AR } from './legal-ar';
import { LEGAL_EN } from './legal-en';
import type { LegalPages } from './legal-types';
import { builtLooks, builtLookTemplates } from '@ebda/shared';
import { DAY_15 } from './setup-help';
import type { Locale } from './site';

/** Template and look counts come from the looks registry, never typed. */
const TEMPLATE_COUNT = builtLookTemplates().length;
const LOOK_COUNT = builtLooks().length;
import { CONTACT_FORM_COPY, type ContactFormCopy } from './contact-form-copy';

const CO = BRAND.company;
const PN = BRAND.product;

/**
 * When any legal document last changed: the footer states this date only. No version: the five
 * documents version independently, so one number would be wrong for most pages (Ruling LEGAL-4).
 */
export const LEGAL_UPDATED = LEGAL_DOC_KEYS.map(
  key => currentLegalVersion(LEGAL_POLICIES, key).publishedAt
).reduce((a, b) => (b > a ? b : a));

export type { ContactFormCopy };

interface StoryStep {
  t: string;
  d: string;
}

interface JourneyStepCopy {
  icon: 'chat' | 'spark' | 'bag' | 'check' | 'box' | 'card' | 'search' | 'truck';
  text: string;
  state: string;
}

export interface StoryCopy {
  title: string;
  /** The four steps in order: what you do, and the one line that says how. */
  steps: [StoryStep, StoryStep, StoryStep, StoryStep];
  /** Step 1 in the phone: the labels of the setup's own first screen (apps/admin onboarding.flow.store), filled in. */
  setup: {
    title: string;
    name: string;
    nameValue: string;
    link: string;
    linkValue: string;
    available: string;
    logo: string;
    next: string;
  };
  /** Step 3 in the phone: the colour row. */
  colours: string;
  /** The app name and "now" on every notification. */
  app: string;
  now: string;
  /** The notifications at the end, one after the other; the last one stays. Only what the owner's phone really gets (onesignal.service.ts). */
  toasts: { t: string; d: string }[];
  phoneLabel: string;
}

/** One vertical of the 3D section: a look's product page around a real 3D model. */
export interface Model3dVertical {
  name: string;
  kind: string;
  /** The demo product on the phone's product page (illustrative: no real shop). */
  product: { name: string; price: number; desc: string };
  /** Accessible name of the 3D canvas and alt of its still image. */
  alt: string;
  /** Colour names for the model's glTF variants (qamar, jasmine, dahab), by variant id. */
  variants?: Record<string, string>;
}

export interface Model3dCopy {
  title: string;
  lead: string;
  tablistLabel: string;
  /** Badge on the phone: the shop and product are illustrations. */
  badge: string;
  /** aria-label of the phone region. */
  pageLabel: string;
  /** Hint shown over the live model. */
  hint: string;
  ar: string;
  loading: string;
  error: string;
  /** Screen-reader only: how to turn the model from the keyboard. */
  keys: string;
  colourLabel: string;
  addToCart: string;
  /** Shown instead of the live model for reduced motion / Save-Data: a button that loads it. */
  load: string;
  qr: { title: string; hint: string; alt: string };
  footnote: string;
  /** The home shows 3D as one compact item; this links to the live viewer on /features. */
  more: string;
  verticals: Record<'qamar' | 'lamma' | 'jasmine' | 'dahab', Model3dVertical>;
}

/** The three hero features of the features section, each with a visual. */
export interface HeroFeatures {
  editor: {
    t: string;
    d: string;
    /** Visual: the editor's section list, a colour row, and the preview. */
    sectionsLabel: string;
    sections: string[];
    colourLabel: string;
    previewAlt: string;
  };
  orders: {
    t: string;
    d: string;
    /** Visual: a customer's WhatsApp order message and the push notification it triggers. */
    chatLabel: string;
    message: string[];
    send: string;
    pushT: string;
    pushD: string;
  };
}

export interface LookCopy {
  name: string;
  /** Who this look is for. */
  who: string;
  /** The bold idea behind it. */
  idea: string;
}

export interface LooksCopy {
  title: string;
  lead: string;
  tablistLabel: string;
  /** Badge on every phone: the photos and shops are illustrations. */
  badge: string;
  /** aria-label of the A/B/C look switch (phone width). */
  switchLabel: string;
  ideaLabel: string;
  loading: string;
  failed: string;
  retry: string;
  /** English page only: the phones stay Arabic. */
  bilingualNote: string;
  /** Templates with a live demo store (`DEMO_STORES`) link each look to it. */
  live: { link: string };
  /** Tab labels, in tab order: id matches /looks/<id>.html. */
  templates: { id: string; name: string; kind: string }[];
  /** The three looks (A, B, C) of each template. */
  items: Record<string, [LookCopy, LookCopy, LookCopy]>;
}

export interface Copy {
  meta: { title: string; description: string };
  skip: string;
  /** The one line on the home page that says who makes the Store (NAME-AR-AI-STUDIO-1223): the words, then the company name. */
  madeBy: { words: string; name: string };
  nav: {
    label: string;
    features: string;
    solutions: string;
    pricing: string;
    resources: string;
    looks: string;
    login: string;
    start: string;
    menu: string;
    switchTo: string;
    switchLabel: string;
    /** The Products menu (BRAND-ARCH-1): one entry per LIVE product; the others are added when they ship. */
    products: string;
    storeBlurb: string;
    /** The Ebda Chat entry of the same menu (LAUNCH-SUITE-1). */
    whatsappBlurb: string;
    contact: string;
    /** The header's "More" menu (FAQ, About, Contact): keeps the top row to one line. */
    more: string;
    about: string;
  };
  hero: {
    h1: string;
    /** Names the product (BRAND.product), then what it gives you. */
    sub: string;
    /** Ruling POSITION-1: the eliminated monthly cost, from lib/positioning.ts. */
    cta: string;
    /** Three facts in a hairline strip under the hero button: zero commission first (designer M1, design v2). */
    facts: { n: string; l: string }[];
    /** The payment and shipping strap right under the hero (Ruling MKT-PROVIDER-STRIP-2, replacing MKT-NO-PROVIDER-STRIP-1): names, logos in the markup. */
    strip: { label: string; pay: string; cod: string; cards: string; ship: string };
    /** The fact about the price: "from 1,490" + unit; the number comes from the plan catalogue, never typed here. */
    priceFact: { from: string; l: string };
    /** The product's own new-order push notifications around the hero phone (heading and body exactly as the merchant's phone shows them: `<number> من <customer> — <total>`), three at most. */
    events: { t: string; d: string }[];
    /** The one quiet link: a live demo store, near the top (book audit 2026-12-08, change 5). */
    demoLine: string;
    /** Said beside the sample order notices. */
    sampleNote: string;
    /** aria-label of the decorative product events. */
    eventsLabel: string;
  };
  /** The /credits page (Ruling MKT-12): attribution for the third-party 3D models and the illustrative photos. */
  creditsPage: {
    title: string;
    desc: string;
    intro: string;
    modelsH: string;
    modelsLead: string;
    author: string;
    source: string;
    license: string;
    changes: string;
    triangles: string;
    use: string;
    photosH: string;
    photosP: string;
    modified: string;
  };
  /** The /contact page (6c): every way to reach Ebda AI Studio, one line each. */
  contactPage: {
    title: string;
    desc: string;
    lead: string;
    emailH: string;
    emailP: string;
    whatsappH: string;
    whatsappP: string;
    socialH: string;
    helpH: string;
    helpP: string;
    helpLink: string;
    statusLink: string;
    securityH: string;
    securityP: string;
    company: string;
    /** The studio enquiry form (Ruling CONTACT-FORM-1). */
    form: ContactFormCopy;
    otherH: string;
  };
  /** The home's "how it works" in the v2.2 boxless system journey (Journey.tsx): 4 steps of the merchant's own path on Ebda Store. */
  journey: {
    title: string;
    label: string;
    steps: [JourneyStepCopy, JourneyStepCopy, JourneyStepCopy, JourneyStepCopy];
  };
  /** The Dahab store coming together inside a phone, one complete screen per step (StoryPlay.tsx), on /features. */
  story: StoryCopy;
  /** The product page running a real 3D model (the same viewer merchants get), per vertical. */
  model3d: Model3dCopy;
  /** The interactive template + look picker (5 templates x 3 looks, phone previews). */
  looks: LooksCopy;
  features: {
    title: string;
    hero: HeroFeatures;
    /** The rest of the features: a compact list. */
    items: { t: string; d: string }[];
  };
  pricing: {
    title: string;
    note: string;
    perMonth: string;
    annual: string;
    /** Said beside the yearly price, with a link to the refund policy (YEARLY-NO-REFUND-LINE-1222). */
    noRefund: string;
    refundLink: string;
    compareTitle: string;
    /** Legend of the phone-width plan switcher (screen readers). */
    pickLabel: string;
    yes: string;
    no: string;
    trial: string;
    planCta: string;
    planCtaAnnual: string;
  };
  faq: { title: string; items: { q: string; a: string }[] };
  /** The public WhatsApp line (number comes from BRAND.contact.whatsapp). */
  whatsapp: {
    /** Visible link label next to the icon. */
    label: string;
    /** aria-label of the icon-only header link; the number is appended. */
    aria: string;
    /** One line under the FAQ; ends before the link. */
    faq: string;
  };
  /** Footer contact block. */
  contact: { title: string; hello: string; security: string };
  start: {
    title: string;
    lead: string;
    firstMerchantLabel: string;
    cta: string;
  };
  /** The footer's links and labels come from the brand module (`siteFooter`); only the legal-update line is marketing's own. */
  footer: { legalVersion: string; dataDeletion: string };

  legalPages: LegalPages;
}

export const COPY: Record<Locale, Copy> = {
  ar: {
    meta: {
      title: `${PN.nameAr} — افتح متجرك والذكاء الاصطناعي يشتغل معاك`,
      description:
        'ابدأ ستور: متجرك أونلاين من غير مبرمج، والذكاء الاصطناعي بيكتبلك عنوان المنتج في جوجل. كاش وإنستاباي من أول يوم، وصفر عمولة.',
    },
    skip: 'روح للمحتوى',
    madeBy: { words: 'ابدأ ستور منتج من', name: CO.shortNameAr },
    nav: {
      label: 'التنقل الرئيسي',
      features: 'المميزات',
      solutions: 'إزاي بيشتغل',
      pricing: 'الأسعار',
      resources: 'أسئلة',
      looks: 'القوالب',
      login: 'دخول',
      start: 'افتح متجرك',
      menu: 'القائمة',
      switchTo: 'English',
      switchLabel: 'Switch to English',
      products: 'المنتجات',
      storeBlurb: 'متجرك أونلاين من غير مبرمج',
      whatsappBlurb: 'صندوق واحد لرسايل عملائك على واتساب. هيفتح قريب',
      contact: 'تواصل معانا',
      more: 'المزيد',
      about: 'عن الاستوديو',
    },
    hero: {
      h1: 'عميلك يطلب بنفسه، والذكاء الاصطناعي يشتغل معاك.',
      sub: 'بدل ما ترد على «بكام؟» طول اليوم، متجرك يعرض السعر والمقاس وياخد الطلب. والذكاء الاصطناعي يكتب عنوان منتجك في جوجل، وإنت تراجعه.',
      cta: 'افتح متجرك',
      facts: [
        { n: '0%', l: 'عمولة على طلباتك' },
        { n: '14', l: 'يوم ببلاش' },
      ],
      priceFact: { from: 'من', l: 'جنيه في الشهر' },
      strip: {
        label: 'طرق الدفع وشركات الشحن',
        pay: 'بتقبض',
        cod: 'الدفع عند الاستلام',
        cards: 'كارت ومحفظة بحسابك',
        ship: 'بتشحن مع',
      },
      events: [
        { t: 'طلب جديد', d: 'نهى سمير · 9,800 ج.م' },
        { t: 'طلب جديد', d: 'مريم عادل · 3,500 ج.م' },
        { t: 'طلب جديد', d: 'أحمد فتحي · 14,500 ج.م' },
      ],
      demoLine: 'ادخل متجر تجريبي ولفّ فيه زي عميلك',
      sampleNote: 'مثال توضيحي، مش طلبات حقيقية.',
      eventsLabel: 'إشعارات طلبات جديدة على موبايلك',
    },
    model3d: {
      title: 'خلّي عميلك يقلّب المنتج بإيده.',
      lead: 'ارفع موديل 3D لمنتجك، وعميلك يلفّه ويغيّر لونه ويشوفه في أوضته، من صفحة المنتج على متجرك.',
      tablistLabel: 'اختار شكل المتجر',
      badge: 'صور وأمثلة توضيحية',
      pageLabel: 'صفحة منتج على متجر تجريبي، بموديل 3D بيلف',
      hint: 'اسحب عشان تلفّه',
      ar: 'شوفه في مكانك',
      loading: 'بنحمّل الموديل...',
      error: 'الموديل ماحمّلش. جرّب تاني.',
      keys: 'اضغط على الموديل واستعمل الأسهم عشان تلفّه، وزرار + و- للتقريب.',
      colourLabel: 'اللون',
      addToCart: 'أضف للسلة',
      load: 'شغّل الموديل 3D',
      qr: {
        title: 'شوفه في أوضتك',
        hint: 'وجّه كاميرا موبايلك على الكود، واضغط «شوفه في مكانك».',
        alt: 'كود QR بيفتح موديل {name} على موبايلك',
      },
      footnote: 'متاح في كل الباقات.',
      more: 'جرّب الموديل بنفسك',
      verticals: {
        qamar: {
          name: 'قمر',
          kind: 'أزياء وأحذية',
          product: {
            name: 'كوتشي قمر اليومي',
            price: 1450,
            desc: 'خفيف ومريح لليوم كله، ومتاح بـ3 ألوان.',
          },
          alt: 'موديل 3D لكوتشي رياضي، اسحب عشان تلفّه',
          variants: { midnight: 'أزرق', beach: 'وردي', street: 'أسود' },
        },
        lamma: {
          name: 'لمّة',
          kind: 'البيت والمطبخ',
          product: {
            name: 'حلة فخار بغطاها',
            price: 380,
            desc: 'فخار مزجّج بيسوّي الأكل على نار هادية، وبيحافظ على سخونته على السفرة.',
          },
          alt: 'موديل 3D لحلة فخار بغطاها، اسحب عشان تلفّها',
        },
        jasmine: {
          name: 'ياسمين',
          kind: 'جمال وعناية بالبشرة',
          product: {
            name: 'سيروم ياسمين 30 مل',
            price: 420,
            desc: 'سيروم خفيف بقطّارة، ومتاح بـ3 ألوان.',
          },
          alt: 'موديل 3D لزجاجة سيروم بقطّارة، اسحب عشان تلفّها',
          variants: { rose: 'وردي', amber: 'عنبري', sage: 'أخضر مريمية' },
        },
        dahab: {
          name: 'دهب',
          kind: 'مجوهرات وهدايا',
          product: {
            name: 'خاتم سوليتير',
            price: 14500,
            desc: 'خاتم رفيع بحجر واحد، ومتاح بـ3 درجات دهب.',
          },
          alt: 'موديل 3D لخاتم سوليتير، اسحب عشان تلفّه',
          variants: { 'yellow-gold': 'دهب أصفر', 'rose-gold': 'دهب روز', 'white-gold': 'دهب أبيض' },
        },
      },
    },
    journey: {
      title: 'من الفكرة لأول أوردر',
      label: 'خطوات فتح متجرك على ابدأ ستور',
      steps: [
        { icon: 'bag', text: 'اختار اسم متجرك واللينك', state: 'ابدأ' },
        { icon: 'box', text: 'ضيف منتجاتك بالصور والأسعار', state: 'منتجاتك' },
        { icon: 'spark', text: 'ظبّط شكل متجرك والذكاء الاصطناعي يشتغل معاك', state: 'شكل المتجر' },
        { icon: 'check', text: 'أول أوردر يوصلك وتتابع الدفع والشحن من موبايلك', state: 'أوردر' },
      ],
    },
    story: {
      title: 'متجرك بيتبني قدامك.',
      steps: [
        { t: 'اختار اسم ولوجو.', d: 'سجّل بإيميل وباسورد، واختار اللينك بتاعك.' },
        { t: 'ضيف منتجاتك.', d: 'بالصور والأسعار والمقاسات، أو من ملف إكسل.' },
        { t: 'ظبّط ألوانك وصورك.', d: 'اختار شكل متجرك، وكل حاجة فيه تتعدّل.' },
        { t: 'وأول طلب يوصلك.', d: 'وتابع الدفع والشحن من موبايلك.' },
      ],
      setup: {
        title: 'سمّي متجرك',
        name: 'اسم المتجر',
        nameValue: 'دهب',
        link: 'لينك المتجر',
        linkValue: 'dahab-shop',
        available: 'اللينك متاح.',
        logo: 'الشعار',
        next: 'كمّل',
      },
      colours: 'الألوان',
      app: 'ابدأ ستور',
      now: 'دلوقتي',
      toasts: [
        { t: 'وصلك إيصال إنستاباي', d: 'راجعه وأكّد الطلب' },
        { t: 'طلب جديد', d: '3,500 ج.م · إنستاباي' },
        { t: 'طلب جديد', d: '9,800 ج.م · كاش' },
      ],
      phoneLabel:
        'متجر مجوهرات (قالب دهب) بيتبني على الموبايل: اسم ولوجو، منتجات، ألوان وصور، وبعدين توصله الطلبات والإشعارات. صور وأمثلة توضيحية، مش طلبات حقيقية.',
    },
    looks: {
      title: 'اختار قالب، وبعدين اختار شكله.',
      lead: `${TEMPLATE_COUNT} قوالب و${LOOK_COUNT} شكل، وهنا 3 من كل قالب. لفّ جوه أي موبايل واضغط زي ما عميلك هيعمل. الصور والأسماء والتقييمات اللي جواها أمثلة.`,
      tablistLabel: 'القوالب',
      badge: 'مثال توضيحي',
      switchLabel: 'الشكل',
      ideaLabel: 'الفكرة',
      loading: 'بنحمّل القالب...',
      failed: 'القالب ماحمّلش.',
      retry: 'جرّب تاني',
      bilingualNote: '',
      live: { link: 'افتح المتجر الحي' },
      templates: [
        { id: 'qamar', name: 'قمر', kind: 'أزياء وبوتيكات' },
        { id: 'souq', name: 'سوق', kind: 'تجزئة وإلكترونيات' },
        { id: 'jasmine', name: 'ياسمين', kind: 'جمال وعناية بالبشرة' },
        { id: 'lamma', name: 'لمّة', kind: 'أكل بيت ومطابخ منزلية' },
        { id: 'dahab', name: 'دهب', kind: 'مجوهرات وهدايا وشغل إيد' },
      ],
      items: {
        qamar: [
          {
            name: 'أتيليه',
            who: 'لبوتيك عايز هدومه تتكلم لوحدها: هادي وأبيض وبشكل مجلات.',
            idea: 'صور منتجات كبيرة وتقريبًا من غير زحمة: الهدوم هي الواجهة.',
          },
          {
            name: 'لوك بوك',
            who: 'للستايليست ومحلات الموضة السريعة اللي بتبيع إطلالات مش قطع لوحدها.',
            idea: 'اشتري الإطلالة كلها: كل لوك فيه قطعه وأسعاره، وبضغطة واحدة تضيفهم كلهم.',
          },
          {
            name: 'فاترينة',
            who: 'لملابس المناسبات (فرح وخطوبة وسهرة) اللي المناسبة هي اللي بتحدد الشراء.',
            idea: 'التنقل بالمناسبة: فرح، خطوبة، سهرة، وكل واحدة بألوانها.',
          },
        ],
        souq: [
          {
            name: 'كتالوج',
            who: 'لمحل فيه أصناف كتير والزبون جاي عارف عايز إيه.',
            idea: 'توصل للي عايزه في ضغطتين: البحث والأقسام قبل أي صورة كبيرة.',
          },
          {
            name: 'سوق الليل',
            who: 'لتاجر عايز دفا وشخصية مش جدول مواصفات.',
            idea: 'سوق حيّ ومنوّر من غير زحمة، والبرتقاني محجوز للعروض بس.',
          },
          {
            name: 'شو روم',
            who: 'لمجموعة صغيرة فاخرة (موبايلات، لابتوبات) بتتباع قطعة قطعة.',
            idea: 'المنتج هو البطل، قطعة واحدة في كل شاشة، وزرار مقارنة.',
          },
        ],
        jasmine: [
          {
            name: 'عطارة',
            who: 'للعناية الطبيعية والتراثية اللي الثقة فيها جاية من اللي جواها.',
            idea: 'المكونات الأول: إيه اللي جواه، وبعدين المنتج.',
          },
          {
            name: 'بلوم',
            who: 'للمكياج الملوّن والجمهور الشاب اللي بيشتري بالدرجة.',
            idea: 'لون المنتج هو لون الصفحة، ودرجات اللون في كل حتة.',
          },
          {
            name: 'عيادة',
            who: 'للمنتجات الفعّالة بأسلوب دكاترة الجلدية، والعميل جاي بمشكلة عايز يحلها.',
            idea: 'الروتين هو التنقل: نضّف، عالج، احمي.',
          },
        ],
        lamma: [
          {
            name: 'سفرة العيلة',
            who: 'لمطبخ بيتي بيستلم طلبات في نفس اليوم زي منيو مطعم.',
            idea: 'اطلب زي المنيو مش زي المحل: تابات وأحجام وأزرار إضافة كبيرة.',
          },
          {
            name: 'كشكول المطبخ',
            who: 'لطباخة واحدة معروفة بوشها وحكايتها هي البراند.',
            idea: 'الطباخة هي البراند: حجز مسبق باليوم، والأطباق بتتحكي كحكايات.',
          },
          {
            name: 'سوق طازة',
            who: 'للبقالة وتوصيل الخضار والفاكهة اللي الطلب المتكرر فيها هو الأساس.',
            idea: 'كل حاجة في ضغطتين، وممرات بألوان وإجمالي السلة بيتحدّث لحظيًا.',
          },
        ],
        dahab: [
          {
            name: 'على الإيد',
            who: 'لصايغ دهب زباينه بيقلقوا من المقاس والعيار قبل ما يحبوا القطعة.',
            idea: 'مش معروض، لابسه: كل صورة على الجلد، والمقاس والعيار ظاهرين على طول.',
          },
          {
            name: 'الورشة',
            who: 'لاستوديو فضة شغل إيد صنعته هي سبب إنك تدفع أكتر.',
            idea: 'الصنعة هي المنتج: رسم وصب وتلميع فعلي، ومدة التنفيذ على كل قطعة.',
          },
          {
            name: 'علبة هدية',
            who: 'لمشتري الهدايا اللي بيبدأ من الشخص اللي بيهاديه وميزانيته.',
            idea: 'تسوّق بالشخص والميزانية، والتغليف والكارت ظاهرين قبل الدفع.',
          },
        ],
      },
    },
    features: {
      title: 'عدّل المتجر بإيدك، وإشعار على موبايلك مع كل طلب.',
      hero: {
        editor: {
          t: 'عدّل متجرك زي ما تحب',
          d: 'غيّر الألوان والصور والأقسام، وشوف التغيير قدامك على طول.',
          sectionsLabel: 'أقسام الصفحة',
          sections: ['الغلاف', 'الأقسام', 'المنتجات', 'آراء العملاء'],
          colourLabel: 'لون المتجر',
          previewAlt: 'معاينة صفحة متجر بتتغيّر مع كل تعديل في المحرر',
        },
        orders: {
          t: 'تأكيد الطلب على واتساب',
          d: 'بعد الطلب بالدفع عند الاستلام، العميل يبعتلك رسالة جاهزة بتفاصيل طلبه بضغطة زرار.',
          chatLabel: 'رسالة تأكيد طلب جاهزة على واتساب',
          message: [
            'طلب جديد من المتجر',
            'كوتشي قمر اليومي × 1',
            'الإجمالي: 1,450 ج.م',
            'الدفع عند الاستلام',
          ],
          send: 'أكّد على واتساب',
          pushT: 'طلب جديد · 1,450 ج.م',
          pushD: 'الدفع عند الاستلام',
        },
      },
      items: [
        { t: 'الضريبة محسوبة', d: 'لو مسجّل ضريبيًا، القيمة المضافة بتتحسب لوحدها.' },
        { t: 'دومين باسمك', d: `اربط دومينك، أو خليك على <اسمك>.${BRAND.hosts.storeZone}.` },
        { t: 'عربي وإنجليزي', d: 'متجرك ولوحة التحكم بالعربي من الأساس، ومعاهم إنجليزي.' },
      ],
    },
    pricing: {
      title: 'تلات باقات بالجنيه، وصفر عمولة.',
      note: 'وفّر 25% لو دفعت سنوي. رسوم بوابات الدفع منفصلة.',
      perMonth: 'في الشهر',
      annual: 'سنوي',
      noRefund: 'الاشتراك السنوي مش بيترد.',
      refundLink: 'سياسة الاسترداد',
      compareTitle: 'قارن الباقات',
      pickLabel: 'اختار الباقة',
      yes: 'متاح',
      no: 'مش متاح',
      trial: '14 يوم ببلاش',
      planCta: 'ابدأ بباقة {plan}',
      planCtaAnnual: 'أو ادفع سنوي ووفّر 25%',
    },
    faq: {
      title: 'أسئلة بتتسأل كتير',
      items: [
        {
          q: 'محتاج أعرف برمجة؟',
          a: 'خالص. لو بتعرف تنزّل بوست، هتعرف تعمل متجرك.',
        },
        {
          q: 'عملائي يقدروا يدفعوا أونلاين؟',
          a: 'أيوه. الدفع عند الاستلام وإنستاباي شغالين من أول يوم. والكارت والمحفظة بيشتغلوا لما تربط حسابك إنت في Paymob أو Kashier أو FawryPay، والحساب ده بيتفتح باسمك وبموافقتهم.',
        },
        {
          q: 'أقدر ألغي في أي وقت؟',
          a: 'أيوه، من صفحة الاشتراك في لوحة التحكم، والإلغاء بيسري في آخر المدة المدفوعة.',
        },
        {
          q: 'بياناتي بتاعة مين؟',
          a: 'بتاعتك. منتجاتك وطلباتك وعملاؤك ملكك إنت.',
        },
      ],
    },
    creditsPage: {
      title: 'حقوق الصور والموديلات',
      desc: 'الموديلات ثلاثية الأبعاد والصور اللي في ابدأ ستور، ومين عملها وتحت أي رخصة استخدام، عشان حق كل صاحب شغل يتحفظ.',
      intro:
        'المتاجر اللي بتشوفها على الموقع أمثلة توضيحية. الموديلات ثلاثية الأبعاد اللي في صفحة المنتج مأخوذة من مصادر مفتوحة، وده نسبها كاملة.',
      modelsH: 'موديلات 3D',
      modelsLead: 'كل موديل اتظبط عشان يشتغل خفيف على الموقع. التعديلات مكتوبة قدام كل واحد.',
      author: 'صاحب الموديل',
      source: 'المصدر',
      license: 'الرخصة',
      changes: 'التعديلات',
      triangles: 'المثلثات',
      use: 'بيظهر في',
      photosH: 'صور القوالب',
      photosP:
        'الصور في القوالب الخمسة وأشكالها اتعملت بالذكاء الاصطناعي عشان توضيح الفكرة. مش بتعرض أي محل أو منتج أو شخص حقيقي ومش محتاجة نسب.',
      modified: 'معدّل',
    },
    contactPage: {
      title: 'تواصل مع ابدأ AI Studio',
      desc: 'إيميل وواتساب ومركز المساعدة والإبلاغ عن ثغرة أمنية، كل طرق التواصل مع ابدأ AI Studio موجودة في مكان واحد.',
      lead: 'اكتب لنا بالطريقة اللي تريّحك، وهنرد عليك.',
      emailH: 'إيميل',
      emailP: 'للأسئلة والاستفسارات والشراكات.',
      whatsappH: 'واتساب',
      whatsappP: 'لأسئلة قبل ما تبدأ متجرك.',
      socialH: 'تابعنا',
      helpH: 'محتاج مساعدة في متجرك؟',
      helpP: 'الإجابات المكتوبة وحالة الخدمة أسرع من أي رد.',
      helpLink: 'مركز المساعدة',
      statusLink: 'حالة الخدمة',
      securityH: 'الإبلاغ عن ثغرة أمنية',
      securityP: 'راسلنا على الإيميل ده وهنتعامل معاه بجدية. التفاصيل في ملف security.txt.',
      company: `ابدأ ستور منتج من ${CO.shortNameAr}.`,
      otherH: 'طرق تانية للتواصل',
      form: CONTACT_FORM_COPY.ar,
    },
    whatsapp: {
      label: 'واتساب',
      aria: 'كلّمنا على واتساب',
      faq: 'لسه عندك سؤال؟ كلّمنا على واتساب وهنرد عليك:',
    },
    contact: {
      title: 'تواصل معانا',
      hello: 'أسئلة واستفسارات',
      security: 'الإبلاغ عن ثغرة أمنية',
    },
    start: {
      title: 'افتح متجرك النهاردة.',
      lead: DAY_15.ar.short,
      firstMerchantLabel: 'أول تاجر على ابدأ ستور',
      cta: 'افتح متجرك',
    },
    footer: {
      dataDeletion: 'حذف البيانات',
      legalVersion: `آخر تحديث للوثائق القانونية: ${formatLegalDate(LEGAL_UPDATED, 'ar')}.`,
    },
    legalPages: LEGAL_AR,
  },
  en: {
    meta: {
      title: `${PN.nameEn} — Open your store, the AI works alongside you`,
      description:
        'Ebda Store: your online store, no developer needed, with AI that writes your product’s Google title. Cash and InstaPay, 0% commission.',
    },
    skip: 'Skip to content',
    madeBy: { words: 'Ebda Store is made by', name: CO.shortNameEn },
    nav: {
      label: 'Main navigation',
      features: 'Features',
      solutions: 'How it works',
      pricing: 'Pricing',
      resources: 'FAQ',
      looks: 'Templates',
      login: 'Log in',
      start: 'Open your store',
      menu: 'Menu',
      switchTo: 'العربية',
      switchLabel: 'التبديل إلى العربية',
      products: 'Products',
      storeBlurb: 'Your online store, no developer needed',
      whatsappBlurb: 'One shared inbox for your WhatsApp messages. Opens soon',
      contact: 'Contact',
      more: 'More',
      about: 'About the studio',
    },
    hero: {
      h1: 'Customers order for themselves. The AI works alongside you.',
      sub: 'Instead of answering “how much?” all day, your store shows the price and size and takes the order. The AI writes your product’s Google title, and you review it.',
      cta: 'Open your store',
      facts: [
        { n: '0%', l: 'commission on your orders' },
        { n: '14', l: 'days free' },
      ],
      priceFact: { from: 'From', l: 'EGP a month' },
      strip: {
        label: 'Payment methods and shipping companies',
        pay: 'Get paid',
        cod: 'Cash on delivery',
        cards: 'Cards and wallets, your own account',
        ship: 'Ship with',
      },
      events: [
        { t: 'New order', d: 'Noha Samir · EGP 9,800' },
        { t: 'New order', d: 'Mariam Adel · EGP 3,500' },
        { t: 'New order', d: 'Ahmed Fathy · EGP 14,500' },
      ],
      demoLine: 'Walk through a demo store the way your customer would',
      sampleNote: 'Example only, not real orders.',
      eventsLabel: 'New order notifications on your phone',
    },
    model3d: {
      title: 'Let shoppers turn it in their hands.',
      lead: 'Upload a 3D model and customers spin it, switch colours and place it in their room, right on your product page.',
      tablistLabel: 'Pick a store look',
      badge: 'Illustrative',
      pageLabel: 'A product page on a demo store, with a turning 3D model',
      hint: 'Drag to turn',
      ar: 'View in your space',
      loading: 'Loading the model...',
      error: 'The model did not load. Try again.',
      keys: 'Focus the model and use the arrow keys to turn it, and + and - to zoom.',
      colourLabel: 'Colour',
      addToCart: 'Add to cart',
      load: 'Load the 3D model',
      qr: {
        title: 'See it in your room',
        hint: 'Point your phone camera at the code, then tap “View in your space”.',
        alt: 'QR code that opens the {name} model on your phone',
      },
      footnote: 'Included on every plan.',
      more: 'Try the viewer',
      verticals: {
        qamar: {
          name: 'Qamar',
          kind: 'Fashion and shoes',
          product: {
            name: 'Qamar everyday sneaker',
            price: 1450,
            desc: 'Light and comfortable all day, in three colours.',
          },
          alt: '3D model of a sneaker; drag to turn it',
          variants: { midnight: 'Blue', beach: 'Rose', street: 'Black' },
        },
        lamma: {
          name: 'Lamma',
          kind: 'Home and kitchen',
          product: {
            name: 'Lidded clay pot',
            price: 380,
            desc: 'Glazed earthenware that cooks slowly and keeps the food hot at the table.',
          },
          alt: '3D model of a lidded clay cooking pot; drag to turn it',
        },
        jasmine: {
          name: 'Jasmine',
          kind: 'Beauty and skincare',
          product: {
            name: 'Jasmine serum 30 ml',
            price: 420,
            desc: 'A light serum with a dropper, in 3 colours.',
          },
          alt: '3D model of a dropper serum bottle; drag to turn it',
          variants: { rose: 'Rose', amber: 'Amber', sage: 'Sage' },
        },
        dahab: {
          name: 'Dahab',
          kind: 'Jewellery and gifts',
          product: {
            name: 'Solitaire ring',
            price: 14500,
            desc: 'A slim ring with a single stone, in 3 shades of gold.',
          },
          alt: '3D model of a solitaire ring; drag to turn it',
          variants: {
            'yellow-gold': 'Yellow gold',
            'rose-gold': 'Rose gold',
            'white-gold': 'White gold',
          },
        },
      },
    },
    journey: {
      title: 'From idea to first order',
      label: 'The steps to open your store on Ebda Store',
      steps: [
        { icon: 'bag', text: 'Pick your store’s name and link', state: 'Start' },
        { icon: 'box', text: 'Add your products with photos and prices', state: 'Products' },
        {
          icon: 'spark',
          text: 'Tune your store’s look, with AI working beside you',
          state: 'Look',
        },
        {
          icon: 'check',
          text: 'The first order arrives; follow payment and shipping from your phone',
          state: 'Order',
        },
      ],
    },
    story: {
      title: 'Watch your store come together.',
      steps: [
        { t: 'Pick a name and logo.', d: 'Sign up with email and password, then pick your link.' },
        { t: 'Add your products.', d: 'Photos, prices and sizes, or an Excel file.' },
        { t: 'Tune your colours and photos.', d: 'Pick your store’s look, everything editable.' },
        { t: 'And the first order arrives.', d: 'Follow payment and shipping from your phone.' },
      ],
      setup: {
        title: 'Name your store',
        name: 'Store name',
        nameValue: 'Dahab',
        link: 'Store link',
        linkValue: 'dahab-shop',
        available: 'This link is free.',
        logo: 'Logo',
        next: 'Continue',
      },
      colours: 'Colours',
      app: 'Ebda Store',
      now: 'now',
      toasts: [
        { t: 'InstaPay receipt', d: 'Check it and confirm' },
        { t: 'New order', d: 'EGP 3,500 · InstaPay' },
        { t: 'New order', d: 'EGP 9,800 · cash' },
      ],
      phoneLabel:
        'A jewellery store (the Dahab template) being built on a phone: name and logo, products, colours and photos, then orders and notifications. Illustrative.',
    },
    looks: {
      title: 'Pick a template, then pick its look.',
      lead: `${TEMPLATE_COUNT} templates, ${LOOK_COUNT} looks, three of each template shown here. Scroll and tap inside a phone the way your customers will. The photos, names and reviews inside are samples, in Arabic with prices in EGP, as an Egyptian shop would run them.`,
      tablistLabel: 'Templates',
      badge: 'Example only, Arabic store',
      switchLabel: 'Look',
      ideaLabel: 'Bold idea',
      loading: 'Loading the template...',
      failed: 'The template did not load.',
      retry: 'Try again',
      bilingualNote:
        'Every template ships in Arabic and English. The previews here are shown in Arabic.',
      live: { link: 'Open the live store' },
      templates: [
        { id: 'qamar', name: 'Qamar', kind: 'Fashion and boutiques' },
        { id: 'souq', name: 'Souq', kind: 'General retail and electronics' },
        { id: 'jasmine', name: 'Jasmine', kind: 'Beauty and skincare' },
        { id: 'lamma', name: 'Lamma', kind: 'Home food and home kitchens' },
        { id: 'dahab', name: 'Dahab', kind: 'Jewellery, handmade and gifts' },
      ],
      items: {
        qamar: [
          {
            name: 'Atelier',
            who: 'For a boutique whose clothes should speak alone: calm, white, editorial.',
            idea: 'Oversized product photography with almost no chrome: the clothes are the interface.',
          },
          {
            name: 'Lookbook',
            who: 'For stylists and fast-fashion shops that sell outfits, not single pieces.',
            idea: 'Shop the whole outfit: each look carries its items and prices, one tap adds the lot.',
          },
          {
            name: 'Vitrine',
            who: 'For occasion wear (weddings, engagements, evenings) where the event decides the purchase.',
            idea: 'Occasion-first navigation: wedding, engagement, evening, each on its own palette band.',
          },
        ],
        souq: [
          {
            name: 'Catalogue',
            who: 'For a shop with many SKUs where shoppers arrive knowing what they want.',
            idea: 'Find it in two taps: search and categories come before any hero.',
          },
          {
            name: 'Night souq',
            who: 'For a retailer who wants warmth and personality, not a spec sheet.',
            idea: 'A market that feels lit and alive without clutter; orange is reserved for deals only.',
          },
          {
            name: 'Showroom',
            who: 'For a small, premium range (phones, laptops) sold one object at a time.',
            idea: 'Product as hero, one object per screen, with a compare toggle.',
          },
        ],
        jasmine: [
          {
            name: 'Apothecary',
            who: 'For natural and heritage skincare where trust comes from what is inside.',
            idea: 'Ingredients first: what is in it, then the product.',
          },
          {
            name: 'Bloom',
            who: 'For colour cosmetics and a young audience that shops by shade.',
            idea: 'The colour of the product is the colour of the page; shade swatches everywhere.',
          },
          {
            name: 'Clinic',
            who: 'For dermatologist-style actives where the shopper has a concern to solve.',
            idea: 'The routine is the navigation: cleanse, treat, protect.',
          },
        ],
        lamma: [
          {
            name: 'Family table',
            who: 'For a home kitchen that takes same-day orders like a restaurant menu.',
            idea: 'Order like a menu, not like a shop: tabs, portions, big add buttons.',
          },
          {
            name: 'Kitchen notebook',
            who: 'For a single named cook whose face and story are the brand.',
            idea: 'The cook is the brand: pre-order by day, dishes told as stories.',
          },
          {
            name: 'Fresh market',
            who: 'For grocery and produce delivery where repeat baskets matter.',
            idea: 'Everything in two taps, with colour-coded aisles and a live cart total.',
          },
        ],
        dahab: [
          {
            name: 'Worn',
            who: 'For a gold jeweller whose customers worry about size and karat before they fall in love.',
            idea: 'Worn, not displayed: every photo is on skin, and size and karat are always visible.',
          },
          {
            name: 'Workshop',
            who: 'For a handmade silver studio whose craft is the reason to pay more.',
            idea: 'The making is the product: a real draw, cast, polish sequence and a lead time on every piece.',
          },
          {
            name: 'Gift box',
            who: 'For gift buyers who start from who it is for and how much they can spend.',
            idea: 'Shop by recipient and budget, with the wrapping and card visible before checkout.',
          },
        ],
      },
    },
    features: {
      title: 'Edit the store yourself. A push on your phone for every order.',
      hero: {
        editor: {
          t: 'Edit your store your way',
          d: 'Change colours, photos and sections, and watch it update live.',
          sectionsLabel: 'Page sections',
          sections: ['Cover', 'Categories', 'Products', 'Reviews'],
          colourLabel: 'Store colour',
          previewAlt: 'A store page preview that changes with every edit in the editor',
        },
        orders: {
          t: 'Order confirmation on WhatsApp',
          d: 'After a cash-on-delivery order, the customer sends you a ready-made message with their order details in one tap.',
          chatLabel: 'A ready-made WhatsApp order confirmation',
          message: [
            'New order from the store',
            'Qamar everyday sneaker × 1',
            'Total: EGP 1,450',
            'Cash on delivery',
          ],
          send: 'Confirm on WhatsApp',
          pushT: 'New order · EGP 1,450',
          pushD: 'Cash on delivery',
        },
      },
      items: [
        { t: 'VAT, handled', d: 'Registered for VAT? It’s calculated for you.' },
        {
          t: 'Your own domain',
          d: `Connect your domain, or stay on <you>.${BRAND.hosts.storeZone}.`,
        },
        {
          t: 'Arabic and English',
          d: 'Your store and dashboard are Arabic first, with English too.',
        },
      ],
    },
    pricing: {
      title: 'Three plans in pounds, 0% commission.',
      note: 'Save 25% when you pay yearly. Payment gateway fees are separate.',
      perMonth: 'a month',
      annual: 'yearly',
      noRefund: 'Yearly plans are not refunded.',
      refundLink: 'Refund policy',
      compareTitle: 'Compare plans',
      pickLabel: 'Choose a plan',
      yes: 'Included',
      no: 'Not included',
      trial: '14 days free',
      planCta: 'Start with {plan}',
      planCtaAnnual: 'Or pay yearly and save 25%',
    },
    faq: {
      title: 'Common questions',
      items: [
        {
          q: 'Do I need to code?',
          a: 'Not at all. If you can post on Instagram, you can build your store.',
        },
        {
          q: 'Can customers pay online?',
          a: 'Yes. Cash on delivery and InstaPay work from day one. Card and wallet payments work once you connect your own Paymob, Kashier or FawryPay account, opened in your name and approved by them.',
        },
        {
          q: 'Can I cancel anytime?',
          a: 'Yes, from the subscription page in your dashboard. It takes effect at the end of the paid period.',
        },
        {
          q: 'Who owns my data?',
          a: 'You do. Your products, orders and customers are yours.',
        },
      ],
    },
    creditsPage: {
      title: 'Credits',
      desc: 'The 3D models and images on Ebda Store: who made them and under which licence, so every creator gets the credit they are due.',
      intro:
        'The stores you see on this site are illustrations. The 3D models on the product page come from openly licensed sources; here is the full attribution.',
      modelsH: '3D models',
      modelsLead:
        'Each model was optimised to load fast on the web. The changes are listed beside each one.',
      author: 'Author',
      source: 'Source',
      license: 'Licence',
      changes: 'Changes',
      triangles: 'Triangles',
      use: 'Shown in',
      photosH: 'Template photos',
      photosP:
        'The photos in the five templates and their looks are AI-generated to illustrate the idea. They show no real shop, product or person and need no attribution.',
      modified: 'modified',
    },
    contactPage: {
      title: 'Contact Ebda AI Studio',
      desc: 'Email, WhatsApp, the help centre and security reports: every way to reach Ebda AI Studio in one place.',
      lead: 'Write to us the way that suits you, and we will reply.',
      emailH: 'Email',
      emailP: 'Questions, enquiries and partnerships.',
      whatsappH: 'WhatsApp',
      whatsappP: 'Questions before you start your store.',
      socialH: 'Follow us',
      helpH: 'Need help with your store?',
      helpP: 'The written answers and the service status are faster than any reply.',
      helpLink: 'Help centre',
      statusLink: 'Service status',
      securityH: 'Report a security issue',
      securityP:
        'Write to this address and we will treat it seriously. Details are in our security.txt.',
      company: `Ebda Store is a product of ${CO.shortNameEn}.`,
      otherH: 'Other ways to reach us',
      form: CONTACT_FORM_COPY.en,
    },
    whatsapp: {
      label: 'WhatsApp',
      aria: 'Chat with us on WhatsApp',
      faq: 'Still have a question? Message us on WhatsApp:',
    },
    contact: {
      title: 'Contact us',
      hello: 'Questions and help',
      security: 'Report a security issue',
    },
    start: {
      title: 'Open your store today.',
      lead: DAY_15.en.short,
      firstMerchantLabel: 'First merchant on Ebda Store',
      cta: 'Open your store',
    },
    footer: {
      dataDeletion: 'Data deletion',
      legalVersion: `Legal documents updated ${formatLegalDate(LEGAL_UPDATED, 'en')}.`,
    },
    legalPages: LEGAL_EN,
  },
};
