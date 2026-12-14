/** Interface copy of the Services index and the line pages (the lines' own copy is in service-lines-content.ts). Wording approved by Ahmad 2026-11-10 (SERVICES-IA-1, SERVICES-COPY-APPROVED-1). */
export const SERVICES_PAGE = {
  ar: {
    nav: 'الخدمات',
    meta: {
      title: 'الخدمات',
      desc: 'برمجيات وذكاء اصطناعي وتسويق من ابدأ ستوديو للذكاء الاصطناعي: متاجر أونلاين، وبرامج على مقاس شغلك، وتدريب واستشارات، وإعلانات ومحتوى.',
    },
    h1: 'قولنا محتاج إيه، وفريقنا بينفذه',
    lead: 'بنقدم ثلاث خدمات: برمجيات، وذكاء اصطناعي، وتسويق. المتجر الأونلاين من ضمن البرمجيات، والتدريب والاستشارات من ضمن الذكاء الاصطناعي.',
    storeNote: 'ومنها المتجر الأونلاين.',
    storeLink: 'اتفرّج على ابدأ ستور',
    coreH: 'البرمجيات والذكاء الاصطناعي',
    coreLead: 'فريقنا يبني ويشغّل ويدرّب.',
    linesH: 'التسويق',
    linesLead:
      'فريق بيخطط وينفذ ويتابع معاك من أول مكالمة، وتقدر تتواصل معنا من صفحة الخدمة مباشرة.',
  },
  en: {
    nav: 'Services',
    meta: {
      title: 'Services',
      desc: 'Software, AI and marketing from Ebda AI Studio: online stores, software made for your work, training and advice, ads and content.',
    },
    h1: 'Tell us what you need, and our team does it',
    lead: 'We offer three things: software, AI and marketing. Online stores are part of the software, and training and advice are part of the AI.',
    storeNote: 'That includes online stores.',
    storeLink: 'See Ebda Store',
    coreH: 'Software and AI',
    coreLead: 'Our team builds, runs and trains.',
    linesH: 'Marketing',
    linesLead:
      'A team that plans, delivers and follows up with you from the first call. You can contact us straight from the service page.',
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
