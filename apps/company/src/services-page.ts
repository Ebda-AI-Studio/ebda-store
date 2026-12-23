/** Interface copy of the Services index and the line pages (the lines' own copy is in service-lines-content.ts). Wording approved by Ahmad 2026-11-10 (SERVICES-IA-1, SERVICES-COPY-APPROVED-1). */
/** How the studio works, said the same way on Services and About (SITES-WORDS-1222; Ahmad reads the final words). */
export const FOUNDER_LED = {
  ar: 'المؤسس بيقود كل مشروع وبيبنيه بنفسه، وبيستعين بأدوات الذكاء الاصطناعي ومساعدين لما المشروع يحتاج.',
  en: 'The founder leads and builds every project himself, with AI tools and helpers when a project needs them.',
} as const;

export const SERVICES_PAGE = {
  ar: {
    nav: 'الخدمات',
    meta: {
      title: 'الخدمات',
      desc: 'برمجيات وذكاء اصطناعي وتسويق من ابدأ ستوديو للذكاء الاصطناعي: متاجر أونلاين، وبرامج على مقاس شغلك، وتدريب واستشارات، وإعلانات ومحتوى.',
    },
    h1: 'قولنا محتاج إيه',
    ask: 'احكيلنا عن شغلك',
    lead: 'بنقدم ثلاث خدمات: برمجيات، وذكاء اصطناعي، وتسويق. المتجر الأونلاين من ضمن البرمجيات، والتدريب والاستشارات من ضمن الذكاء الاصطناعي.',
    storeNote: 'ومنها المتجر الأونلاين.',
    storeLink: 'اتفرّج على ابدأ ستور',
    coreH: 'البرمجيات والذكاء الاصطناعي',
    linesH: 'التسويق',
    linesLead: 'بنخطط وننفذ ونتابع معاك من أول مكالمة، وتقدر تتواصل معانا من هنا مباشرة.',
  },
  en: {
    nav: 'Services',
    meta: {
      title: 'Services',
      desc: 'Software, AI and marketing from Ebda AI Studio: online stores, software made for your work, training and advice, ads and content.',
    },
    h1: 'Tell us what you need',
    ask: 'Tell us about your business',
    lead: 'We offer three things: software, AI and marketing. Online stores are part of the software, and training and advice are part of the AI.',
    storeNote: 'That includes online stores.',
    storeLink: 'See Ebda Store',
    coreH: 'Software and AI',
    linesH: 'Marketing',
    linesLead:
      'We plan, deliver and follow up with you from the first call. You can contact us straight from here.',
  },
} as const;

/** Section labels on a line page, one shared set. */
export const LINE_UI = {
  ar: {
    whatH: 'بنعمل إيه',
    faqH: 'أسئلة شائعة',
  },
  en: {
    whatH: 'What we do',
    faqH: 'Frequently asked questions',
  },
} as const;
