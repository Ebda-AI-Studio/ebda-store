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
      desc: `ابعت رسالتك لـ${S}: خدمات الذكاء الاصطناعي والبرمجيات، والتسويق، أو دعم ${STORE.nameAr} و${CHAT.nameAr}.`,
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
      desc: `Send a message to ${SE}: AI and software services, marketing, or ${STORE.nameEn} and ${CHAT.nameEn} support.`,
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
