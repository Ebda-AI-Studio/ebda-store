import { BRAND } from '@ebda/shared/brand';

/**
 * Home copy, written for a business owner who is not technical (Ahmad 2026-12-07). Every line has to be clear at once to a shop owner in Cairo.
 * tests/unit/company-site.test.ts fails on builders' words (commit, PR, deploy, API...) in the visible text of the home page.
 */
const S = BRAND.company.shortNameAr;
const SE = BRAND.company.shortNameEn;
const STORE = BRAND.product;
const CHAT = BRAND.productWhatsapp;

export const HOME = {
  ar: {
    title: `${S}: متاجر أونلاين وبرامج للشركات`,
    desc: `${S}، القاهرة. بنبني متاجر أونلاين، وبرامج على مقاس شركتك، وذكاء اصطناعي يشيل عنك الشغل المتكرر.`,
    h1: 'بنبني البرنامج اللي شغلك محتاجه.',
    lead: 'متجر أونلاين لمحلك، أو برنامج على مقاس شركتك، أو ذكاء اصطناعي يشيل عنك الشغل المتكرر.',
    cta: 'احكيلنا عن شغلك',
    demo: `متجر تجريبي شغّال على ${STORE.nameAr}`,
    demoOpen: 'افتحه وجرّبه',
    demoPhotos: 'الصور مولّدة بالذكاء الاصطناعي.',
    casesH: 'يمكن ده بيحصل عندك.',
    orders: {
      before: 'الطلبات جاية من كل حتة.',
      messages: [
        'بكام ده؟',
        'لسه فيه مقاس 16؟',
        'بعتلك العنوان امبارح',
        'حوّلت الفلوس، وصلت؟',
        'هو الطلب خرج؟',
      ],
      after: 'متجر واحد، وكل الطلبات في مكان واحد.',
      body: 'العميل يشوف السعر والمقاس ويطلب بنفسه. وانت تفتح تلاقي الطلب بالاسم والعنوان.',
    },
    paper: {
      before: 'الشغل متوزّع على ورق وملفات.',
      items: ['كشكول المخزن', 'شيت الحسابات', 'ورقة المواعيد'],
      after: 'شاشة واحدة على قد شغلك.',
      body: 'بنبني برنامج ماشي بخطوات شغلك انت، على الموبايل والكمبيوتر. لمصنع، أو عيادة، أو مطعم، أو شركة تجارة.',
    },
    repeat: {
      before: 'نفس الرد بيتكتب كل يوم.',
      line: 'أهلًا بيك، السعر والمقاسات كالتالي',
      after: 'الذكاء الاصطناعي يكتب، وانت تراجع.',
      body: 'يجهّز الردود ويكتب وصف المنتجات ويرتّب المعلومات، وفريقك يفضى للي محتاج بني آدم.',
    },
    also: 'وبنعمل كمان تدريب لفريقك، وتسويق، وتصميم، وفعاليات.',
    alsoLink: 'كل الخدمات',
    productsH: 'عايز تبدأ بمتجر جاهز؟',
    storeP: 'متجر باسمك، العميل يختار ويطلب منه، وانت تتابع الطلبات من موبايلك.',
    storeLink: `شوف ${STORE.nameAr}`,
    chatP: 'رسايل واتساب بتاعة شغلك في مكان واحد، جنب متجرك.',
    stepsH: 'هنمشي مع بعض إزاي',
    steps: [
      ['نسمعك', 'تحكيلنا يومك ماشي إزاي وإيه اللي بيعطّلك. وانت اللي تختار نبدأ بإيه.'],
      ['تشوف أول نسخة', 'شاشات تفتحها على موبايلك، وتقول إيه يعجبك وإيه يتغيّر.'],
      ['تجرّبها في شغلك', 'انت وفريقك تستخدموها بإيديكم، واللي يضايقكم نعدّله.'],
      ['نشغّلها ونفضل معاك', 'انت تقول نبدأ إمتى. وبعدها تكلّمنا لما تحتاج سؤال أو تعديل.'],
    ],
    ai: 'الذكاء الاصطناعي بيسرّع شغلنا، فتشوف النتيجة أبدري. والقرار دايمًا لبني آدم.',
    how: 'للي بيحب التفاصيل التقنية: إزاي بنبني',
    contactH: 'احكيلنا عن شغلك.',
    contactP: 'بكلامك العادي، من غير أي كلام تقني.',
    whatsapp: 'على واتساب',
    write: 'أو ابعتلنا رسالة',
    writeLink: 'اكتبها هنا',
    officeH: 'أو قابلنا في القاهرة',
    officeP: 'المقابلة بميعاد محجوز قبلها.',
  },
  // DRAFT: the English page is written after Ahmad approves the Arabic one; it must build and read plainly until then.
  en: {
    title: `${SE}: online stores and software for businesses`,
    desc: `${SE}, Cairo. We build online stores, software made for your company, and AI that takes repeated work off your hands.`,
    h1: 'We build the software your business needs.',
    lead: 'An online store for your shop, software made for your company, or AI that takes repeated work off your hands.',
    cta: 'Tell us about your business',
    demo: `A demo shop running on ${STORE.nameEn}`,
    demoOpen: 'Open it and try it',
    demoPhotos: 'The photos are AI-generated.',
    casesH: 'Does this sound like your day?',
    orders: {
      before: 'Orders come in from everywhere.',
      messages: [
        'How much is this?',
        'Do you still have size 16?',
        'I sent my address yesterday',
        'I paid, did you get it?',
        'Has my order left?',
      ],
      after: 'One store, with every order in one place.',
      body: 'Customers see the price and size and order for themselves. You open it and find the order, with the name and address.',
    },
    paper: {
      before: 'The work is spread over paper and files.',
      items: ['The stock notebook', 'The accounts sheet', 'The appointments sheet'],
      after: 'One screen that fits how you work.',
      body: 'We build software around your own steps, on phone and computer. For a factory, a clinic, a restaurant or a trading company.',
    },
    repeat: {
      before: 'Someone types the same reply every day.',
      line: 'Hello, here are the price and sizes',
      after: 'AI writes it. You check it.',
      body: 'It prepares replies, writes product descriptions and sorts information, so your team has time for what needs a person.',
    },
    also: 'We also train teams, and do marketing, design and events.',
    alsoLink: 'All services',
    productsH: 'Want to start with a ready-made store?',
    storeP:
      'A store in your name. Customers choose and order, and you follow the orders from your phone.',
    storeLink: `See ${STORE.nameEn}`,
    chatP: "Your business's WhatsApp messages in one place, next to your store.",
    stepsH: 'How we work together',
    steps: [
      [
        'We listen',
        'You tell us how your day runs and what slows it down. You choose where we start.',
      ],
      [
        'You see a first version',
        'Screens you open on your phone. You say what you like and what should change.',
      ],
      ['You try it at work', 'You and your team use it yourselves, and we fix what bothers you.'],
      [
        'We launch and stay with you',
        'You say when we start. After that, call us with a question or a change.',
      ],
    ],
    ai: 'AI speeds up our work, so you see results sooner. A person always makes the decisions.',
    how: 'If you like technical detail: how we build',
    contactH: 'Tell us about your business.',
    contactP: 'In your own words, nothing technical.',
    whatsapp: 'On WhatsApp',
    write: 'Or send us a message',
    writeLink: 'Write it here',
    officeH: 'Or meet us in Cairo',
    officeP: 'Meetings are by appointment, booked ahead.',
  },
} as const;

/** The product names come from BRAND, never typed here. */
export const PRODUCT_NAMES = {
  ar: { store: STORE.nameAr, chat: CHAT.nameAr },
  en: { store: STORE.nameEn, chat: CHAT.nameEn },
} as const;
