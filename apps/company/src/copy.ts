import { BRAND } from '@ebda/shared/brand';

/** Company-level copy of ebdaaistudio.com. The services' own copy is service-lines-content.ts (moved from ebda.app, wording approved 2026-11-10). */
const S = BRAND.company.shortNameAr;
const SE = BRAND.company.shortNameEn;
const STORE = BRAND.product;
const CHAT = BRAND.productWhatsapp;

export const COPY = {
  ar: {
    skip: 'روح للمحتوى',
    nav: {
      products: 'المنتجات',
      services: 'الخدمات',
      about: 'عن الاستوديو',
      contact: 'تواصل معنا',
    },
    langLabel: 'English',
    menu: 'القائمة',
    how: {
      title: `إزاي بنبني | ${S}`,
      desc: `سجل ميزة حقيقية من الريبو العام بتاع ${S}، من أول سطر لحد ما اشتغلت، بتوقيتها.`,
      h1: 'إزاي بنبني',
      lead: 'الصفحة دي للي بيحب التفاصيل التقنية: سجل ميزة حقيقية من الريبو العام بتاعنا، بتوقيتها.',
      record: {
        label: 'سجل شغل حقيقي',
        title: 'دخول التاجر بكود على الإيميل',
        meta: '{add} سطر اتضاف، {del} اتشال، في {files} ملف و{commits} commit',
        axis: 'الوقت من أول commit لحد ما بقى شغّال، مرسوم بالمقياس',
        cols: { at: 'الوقت', plus: 'من البداية', what: 'اللي حصل', ref: 'المرجع' },
        decisionTag: 'قرار بشري',
        decision:
          'قرار صاحب الشركة قبل أول سطر: كود على الإيميل مش على واتساب، لأن واتساب بيتحاسب على كل رسالة.',
        decisionRef: 'قرار 46',
        ev: {
          start: 'أول commit على الفرع.',
          pr: 'اتفتح الـPR وبدأت الاختبارات.',
          'ci-fail': 'الاختبارات وقعت بعد {dur}.',
          review:
            'وكيل مراجعة غير اللي كتب: {warn} تحذيرات و{info} ملاحظات و{crit} حرج. طلب: جلسات تانية ممكن تتأثر، ومسار ممكن يقفل المستخدم، واختبارات مبتفشلش لو الكود اتكسر.',
          fix: 'رد على المراجعة: اختبارات بتكسر الكود عمدًا عشان تتأكد إنها بتفشل.',
          'ci-pass': 'الاختبارات عدّت كلها بعد {dur}.',
          approve: 'موافقة مكتوبة من جلسة تانية غير اللي كتبت، وختم حسب قاعدة صاحب الشركة.',
          queue: 'اختبار الدمج في الطابور: {dur} وعدّى.',
          merge: 'اتدمج في main.',
          live: 'شغّال في الإنتاج بعد {dur} من الدمج.',
        },
        readout: {
          live: 'من أول commit لحد ما بقى شغّال: {dur}.',
          merged: 'آخر 30 يوم: {n} تغيير اتدمج.',
          tests: '{n} ملف اختبار آلي في الريبو.',
        },
        source:
          'الأرقام محسوبة بسكريبت من GitHub يوم {date}، والسكريبت والسجل في الريبو العام. الأوقات بتوقيت القاهرة.',
        human: 'الدفع والحسابات والحذف: إنسان بيقرر.',
      },
    },
    about: {
      title: `عن ${S}`,
      desc: `${S}: ستوديو مصري للذكاء الاصطناعي والبرمجيات في القاهرة. مين إحنا، بنعمل إيه، وإزاي تتواصل معانا.`,
      h1: 'ستوديو مصري للذكاء الاصطناعي والبرمجيات.',
      lead: 'بنبني أدوات وخدمات لأصحاب الشغل، عشان يبيعوا أكتر ويتعبوا أقل.',
      doH: 'بنعمل إيه',
      factsH: 'عن الشركة',
      legal: 'الاسم القانوني',
      founded: 'تأسست',
      office: 'المكتب',
      productsH: 'المنتجات',
      productsP: `${STORE.nameAr} و${CHAT.nameAr}: حساب واحد بيفتح الاتنين.`,
      contactCta: 'تواصل معانا',
    },
    contact: {
      title: 'تواصل معنا',
      desc: `ابعت رسالتك لـ${S}: خدمات الذكاء الاصطناعي والبرمجيات، التسويق، التصميم والفعاليات، أو دعم ${STORE.nameAr} و${CHAT.nameAr}.`,
      h1: 'ابعتلنا رسالتك',
      lead: 'قولنا محتاج إيه، وهنرد عليك خلال يوم عمل.',
      emailLead: 'أو راسلنا على',
      officeH: 'المكتب',
      whatsappH: 'واتساب',
      privacy: 'سياسة الخصوصية',
    },
    footer: {
      studio: 'الاستوديو',
      products: 'المنتجات',
      services: 'الخدمات',
      legal: 'قانوني',
      legalNotice: 'الإشعار القانوني',
      privacy: 'الخصوصية',
      terms: 'الشروط',
      rights: 'كل الحقوق محفوظة',
      tag: 'ستوديو للذكاء الاصطناعي والبرمجيات، القاهرة.',
    },
    notFound: {
      title: 'الصفحة مش موجودة',
      p: 'اللينك ده مش موجود. ارجع للرئيسية.',
      cta: 'الرئيسية',
    },
  },
  en: {
    skip: 'Skip to content',
    nav: { products: 'Products', services: 'Services', about: 'About', contact: 'Contact us' },
    langLabel: 'العربية',
    menu: 'Menu',
    how: {
      title: `How we build | ${SE}`,
      desc: `The record of one real feature from the public repository of ${SE}, from the first line to live, with its own timestamps.`,
      h1: 'How we build',
      lead: 'This page is for people who like technical detail: the record of one real feature from our public repository, with its own timestamps.',
      record: {
        label: 'A real work record',
        title: 'Merchant sign-in with an e-mailed code',
        meta: '{add} lines added, {del} removed, in {files} files and {commits} commits',
        axis: 'Time from the first commit to live, drawn to scale',
        cols: { at: 'Time', plus: 'Elapsed', what: 'What happened', ref: 'Reference' },
        decisionTag: 'Human decision',
        decision:
          "The owner's decision before the first line: an e-mailed code, not a WhatsApp code, because WhatsApp charges for every message.",
        decisionRef: 'Decision 46',
        ev: {
          start: 'First commit on the branch.',
          pr: 'Pull request opened, tests started.',
          'ci-fail': 'The tests failed after {dur}.',
          review:
            'A review agent, not the one that wrote it: {warn} warnings, {info} notes, {crit} critical. It asked about: side effects on other sessions, a path that could lock a user out, and tests that cannot fail when the code breaks.',
          fix: 'Reply to the review: tests that break the code on purpose to prove they fail.',
          'ci-pass': 'Every test passed after {dur}.',
          approve:
            "Written approval from a different session than the author, stamped under the owner's standing rule.",
          queue: 'Merge-queue test run: {dur}, passed.',
          merge: 'Merged into main.',
          live: 'Live in production {dur} after the merge.',
        },
        readout: {
          live: 'First commit to live: {dur}.',
          merged: 'Last 30 days: {n} changes merged.',
          tests: '{n} automated test files in the repository.',
        },
        source:
          'Numbers computed by a script from GitHub on {date}; the script and the record are in the public repository. Times are Cairo time.',
        human: 'Payments, accounts and deletion: a person decides.',
      },
    },
    about: {
      title: `About ${SE}`,
      desc: `${SE}: an Egyptian AI and software studio in Cairo. Who we are, what we do, and how to reach us.`,
      h1: 'An Egyptian studio for AI and software.',
      lead: 'We build tools and services for business owners, so they sell more and work less.',
      doH: 'What we do',
      factsH: 'The company',
      legal: 'Legal name',
      founded: 'Founded',
      office: 'Office',
      productsH: 'Products',
      productsP: `${STORE.nameEn} and ${CHAT.nameEn}: one account opens both.`,
      contactCta: 'Contact us',
    },
    contact: {
      title: 'Contact us',
      desc: `Send a message to ${SE}: AI and software services, marketing, design and events, or ${STORE.nameEn} and ${CHAT.nameEn} support.`,
      h1: 'Send us a message',
      lead: 'Tell us what you need and we will reply within one working day.',
      emailLead: 'Or write to',
      officeH: 'Office',
      whatsappH: 'WhatsApp',
      privacy: 'privacy policy',
    },
    footer: {
      studio: 'Studio',
      products: 'Products',
      services: 'Services',
      legal: 'Legal',
      legalNotice: 'Legal notice',
      privacy: 'Privacy',
      terms: 'Terms',
      rights: 'All rights reserved',
      tag: 'An AI and software studio in Cairo.',
    },
    notFound: {
      title: 'Page not found',
      p: 'This link does not exist. Go back home.',
      cta: 'Home',
    },
  },
} as const;
