import type { LegalDoc } from './legal-types';

/**
 * The cookie notice (/cookies/): a plain-language list of the cookies this marketing website and its sign-up pages
 * really set, and which of them wait for a click on Accept. It restates Privacy Policy section 10 and adds no new
 * promise; if the code changes (a cookie added, renamed or given another lifetime), change this page in the same
 * commit. The cookie names and lifetimes come from packages/shared/src/tracking (consent.ts, attribution.ts).
 * Version and date are its own.
 */
const META = { version: '1.0', publishedAt: '2026-11-30' } as const;

export const COOKIES_EN: LegalDoc = {
  title: 'Cookie notice',
  meta: META,
  note: 'This notice restates section 10 of the Privacy Policy. If it differs from the Privacy Policy, the Privacy Policy prevails.',
  sections: [
    {
      h: '1. What a cookie is',
      p: [
        'A cookie is a small text file your browser keeps for a website. Some are needed for the site to work. Others are optional and only measure visits or ads.',
      ],
    },
    {
      h: '2. Cookies that need no consent',
      p: [
        'ebda_consent: remembers your choice on the cookie bar. The bar has two switches, visit measurement (analytics) and ad measurement (marketing), and Accept turns on both, Reject turns off both. It is kept for 180 days. Without it we would ask you again on every page.',
        'The merchant dashboard uses cookies and similar browser storage that are needed to sign you in and keep you signed in: token and refresh_token (up to 1 year) and ebda-session (30 days). It also remembers preferences such as your language and display theme. None of it is used for advertising.',
        'Our hosting provider adds a privacy-friendly web analytics beacon. It sets no cookies, does not use local storage and does not follow you across sites.',
      ],
    },
    {
      h: '3. Optional cookies, only after you press Accept',
      p: [
        'Visit measurement (PostHog) loads only if the analytics switch is on, and ad measurement (Meta Pixel) only if the marketing switch is on. If you reject, neither loads at all.',
        'When either switch is on: ebda_attr keeps the details of the link you arrived from (the campaign and the Meta click id) for 90 days, so we can tell which ad worked, and our own code writes the _fbc cookie (the Meta click id, 90 days) so the pixel and our server agree on the click. PostHog keeps an anonymous visitor id in a cookie and in browser storage whose names start with ph_, for about 1 year, shared with the stores on ebda.app subdomains. When the marketing switch is on, Meta may also set its own _fbp cookie.',
        'If you then sign up, we keep those campaign details with your account, as described in section 10 of the Privacy Policy.',
      ],
    },
    {
      h: '4. Changing your mind',
      p: [
        'Use "Cookie settings" in the footer of any page at any time to accept or reject again. You can also delete cookies from your browser settings; the cookie bar will then ask you again.',
      ],
    },
    {
      h: '5. Stores on Ebda Store',
      p: [
        'The stores that merchants run on Ebda Store have their own cookie bar and their own cookie notice at /cookies on the store.',
      ],
    },
    {
      h: '6. Questions',
      p: [
        'Write to privacy@ebda.app. Your rights over your data are described in the Privacy Policy (https://ebda.app/en/privacy/).',
      ],
    },
  ],
};

export const COOKIES_AR: LegalDoc = {
  title: 'إشعار ملفات تعريف الارتباط',
  meta: META,
  note: 'يلخّص هذا الإشعار البند 10 من سياسة الخصوصية. وإذا اختلف عنها فالعبرة بسياسة الخصوصية.',
  sections: [
    {
      h: '1. ما ملف تعريف الارتباط',
      p: [
        'ملف تعريف الارتباط (الكوكيز) ملف نصي صغير يحفظه متصفحك لموقع معيّن. بعضها ضروري لعمل الموقع، وبعضها اختياري ويقتصر على قياس الزيارات أو الإعلانات.',
      ],
    },
    {
      h: '2. ملفات لا تحتاج إلى موافقتك',
      p: [
        'ebda_consent: يحفظ اختيارك في شريط الكوكيز. وللشريط مفتاحان: قياس الزيارات (التحليلات) وقياس الإعلانات (التسويق)، و«قبول» يفعّلهما معًا و«رفض» يعطّلهما معًا. ويُحفظ لمدة 180 يومًا. ومن دونه كنا سنسألك في كل صفحة.',
        'تستخدم لوحة التاجر ملفات وتخزينًا في المتصفح ضروريين لتسجيل دخولك وإبقائك مسجّلًا: token وrefresh_token (حتى سنة) وebda-session (30 يومًا). وتحفظ أيضًا تفضيلات مثل لغتك ومظهر العرض. ولا يُستخدم شيء منها في الإعلانات.',
        'يضيف مزوّد الاستضافة أداة لقياس الزيارات تحافظ على الخصوصية. ولا تضع هذه الأداة أي ملفات ارتباط ولا تستخدم التخزين المحلي ولا تتتبّعك بين المواقع.',
      ],
    },
    {
      h: '3. ملفات اختيارية، بعد الضغط على «قبول» فقط',
      p: [
        'لا يُحمَّل قياس الزيارات (PostHog) إلا إذا كان مفتاح التحليلات مفعّلًا، ولا يُحمَّل قياس الإعلانات (Meta Pixel) إلا إذا كان مفتاح التسويق مفعّلًا. وإذا رفضت فلا يُحمَّل أيٌّ منهما إطلاقًا.',
        'عند تفعيل أي من المفتاحين: يحفظ ملف ebda_attr بيانات الرابط الذي جئت منه (الحملة ومعرّف النقرة في Meta) لمدة 90 يومًا لنعرف أي إعلان كان فعّالًا، ويكتب موقعنا ملف _fbc (معرّف نقرة Meta، لمدة 90 يومًا) ليتفق البكسل وخادمنا على النقرة نفسها. ويحفظ PostHog معرّف زائر مجهولًا في ملف وفي تخزين المتصفح تبدأ أسماؤهما بـ ph_ لمدة سنة تقريبًا، ويُشارك مع المتاجر على النطاقات الفرعية لـ ebda.app. وعند تفعيل مفتاح التسويق قد تضع Meta ملفها _fbp أيضًا.',
        'وإذا سجّلت حسابًا بعد ذلك نحتفظ ببيانات الحملة هذه مع حسابك، كما يرد في البند 10 من سياسة الخصوصية.',
      ],
    },
    {
      h: '4. تغيير اختيارك',
      p: [
        'اضغط «إعدادات الكوكيز» في تذييل أي صفحة في أي وقت لتقبل أو ترفض من جديد. ويمكنك أيضًا حذف الملفات من إعدادات المتصفح، فيسألك الشريط مرة أخرى.',
      ],
    },
    {
      h: '5. المتاجر على ابدأ ستور',
      p: [
        'للمتاجر التي يشغّلها التجار على ابدأ ستور شريط كوكيز خاص بها وإشعار كوكيز خاص بها على الرابط /cookies في المتجر.',
      ],
    },
    {
      h: '6. للاستفسار',
      p: [
        'راسلنا على privacy@ebda.app. وحقوقك على بياناتك موضحة في سياسة الخصوصية (https://ebda.app/privacy/).',
      ],
    },
  ],
};
