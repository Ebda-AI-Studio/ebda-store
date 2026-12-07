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
    offerH: 'نقدر نعملّك إيه',
    example: 'مثلًا:',
    // one entry per service the site really offers (OFFER_IDS in render.ts); examples are of work we could do, never of a past client
    offer: {
      store: {
        t: 'متجر أونلاين',
        d: 'العميل يتفرّج ويطلب في أي وقت، حتى وانت قافل.',
        ex: 'محل هدوم يعرض المقاسات والألوان، والعميل يطلب من البيت.',
      },
      software: {
        t: 'برنامج لشركتك',
        d: 'خطوات شغلك كلها قدامك، على الموبايل والكمبيوتر.',
        ex: 'مصنع يعرف كل طلبية وصلت لفين من غير ما يتصل بحد.',
      },
      ai: {
        t: 'ذكاء اصطناعي',
        d: 'الكتابة والردود والترتيب اللي بيتكرروا كل يوم ياخدوا وقت أقل.',
        ex: 'شركة تجارة بتوصلها رسايل كتير، فتترتّب ويتجهّز ردها قبل ما الموظف يفتحها.',
      },
      training: {
        t: 'تدريب واستشارات',
        d: 'فريقك يستخدم الذكاء الاصطناعي بنفسه، وتاخد رأي تقني قبل ما تشتري.',
        ex: 'ورشة لموظفين خدمة العملاء على كتابة الردود بالذكاء الاصطناعي.',
      },
      marketing: {
        t: 'تسويق',
        d: 'ناس أكتر تعرفك، وانت عارف كل إعلان جاب إيه.',
        ex: 'مطعم نصوّر أكله ونعمل إعلاناته، ونوريك النتيجة بالأرقام.',
      },
      design: {
        t: 'تصميم وتنفيذ البيوت',
        d: 'تشوف المكان في صورة واقعية وتعرف تكلفته المبدئية قبل التنفيذ.',
        ex: 'شقة جديدة نصمّمها وننفّذها بالمطبخ والأثاث.',
      },
      events: {
        t: 'فعاليات',
        d: 'فريق واحد ماسك اليوم كله، من الدعوة لحد المتابعة بعده.',
        ex: 'شركة بتطلق منتج جديد، والمدعوين بيأكّدوا حضورهم على واتساب.',
      },
    },
    storeH: `${STORE.nameAr}: متجر باسمك.`,
    storeP: 'العميل يختار ويطلب منه، وانت تتابع الطلبات من موبايلك.',
    storeLink: `تفاصيل ${STORE.nameAr}`,
    storeCap: 'صفحة منتج من المتجر التجريبي.',
    chatH: `${CHAT.nameAr}: واتساب شغلك في مكان واحد.`,
    chatP: 'فريقك كله يرد من نفس الشاشة، بدل ما الموبايل يلف بينكم.',
    chatCap: 'مثال للتوضيح، مش محادثة حقيقية.',
    // every line names a function that exists in ebda-whatsapp (capability ids in the PR); nothing here says a merchant can start by himself
    chat: [
      [
        'كل محادثة ليها صاحب',
        'تشوف مين من فريقك ماسك كل عميل، وتكتبوا لبعض ملاحظات العميل مش شايفها.',
      ],
      [
        'الطلب جنب الكلام',
        `لو متجرك على ${STORE.nameAr}، طلبات العميل تظهر وانت بترد عليه. وطلب الدفع عند الاستلام يوصله على واتساب يأكّده بزرار.`,
      ],
      [
        'مساعد ذكي، لو شغّلته',
        'يجاوب على السعر والمتاح من بيانات متجرك، ويسلّم لفريقك لما العميل يطلب حد. وتستلم منه في أي وقت.',
      ],
      [
        'عروض للي وافق بس',
        'عرضك يوصل للعملاء اللي وافقوا يستقبلوه، واللي يكتب «وقف» ما يوصلوش تاني.',
      ],
    ],
    chatCta: `كلّمنا عن ${CHAT.nameAr}`,
    chatLink: `تفاصيل ${CHAT.nameAr}`,
    film: { pause: 'وقّف الفيديو', play: 'شغّل الفيديو' },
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
    offerH: 'What we can do for you',
    example: 'For example:',
    offer: {
      store: {
        t: 'An online store',
        d: 'Customers browse and order at any hour, even when you are closed.',
        ex: 'a clothes shop shows its sizes and colours, and customers order from home.',
      },
      software: {
        t: 'Software for your company',
        d: 'Every step of your work in front of you, on phone and computer.',
        ex: 'a factory sees where each order has got to without phoning anyone.',
      },
      ai: {
        t: 'Artificial intelligence',
        d: 'The writing, replying and sorting you repeat every day takes less time.',
        ex: 'a trading company gets its incoming messages sorted, with a reply ready before anyone opens them.',
      },
      training: {
        t: 'Training and advice',
        d: 'Your team learns to use AI itself, and you get a technical opinion before you buy.',
        ex: 'a workshop for customer service staff on writing replies with AI.',
      },
      marketing: {
        t: 'Marketing',
        d: 'More people know you, and you know what each ad brought in.',
        ex: 'we photograph a restaurant’s food, make its ads and show the results in numbers.',
      },
      design: {
        t: 'Home design and build',
        d: 'You see the place in a realistic picture, with a first cost, before work starts.',
        ex: 'a new flat, designed and finished with its kitchen and furniture.',
      },
      events: {
        t: 'Events',
        d: 'One team runs the whole day, from the invitation to the follow-up.',
        ex: 'a company launches a product, and guests confirm on WhatsApp.',
      },
    },
    storeH: `${STORE.nameEn}: a shop in your name.`,
    storeP: 'Customers choose and order there. You follow the orders from your phone.',
    storeLink: `More about ${STORE.nameEn}`,
    storeCap: 'A product page from the demo shop.',
    chatH: `${CHAT.nameEn}: your WhatsApp, in one place.`,
    chatP: 'Your whole team replies from the same screen, instead of passing one phone around.',
    chatCap: 'An example, not a real conversation.',
    chat: [
      [
        'Someone owns every chat',
        'See who on your team is looking after each customer, and leave each other notes the customer never sees.',
      ],
      [
        'The order beside the chat',
        `If your shop is on ${STORE.nameEn}, you see the customer’s orders while you reply. Cash-on-delivery orders are sent to them on WhatsApp to confirm with one button.`,
      ],
      [
        'An AI assistant, if you turn it on',
        'It answers on price and availability from your store’s own data, and hands over when a customer asks for a person. You can take over at any time.',
      ],
      [
        'Offers only to people who agreed',
        'Your offer goes to customers who said yes to receiving it. Anyone who replies “stop” gets no more.',
      ],
    ],
    chatCta: `Talk to us about ${CHAT.nameEn}`,
    chatLink: `More about ${CHAT.nameEn}`,
    film: { pause: 'Pause video', play: 'Play video' },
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
