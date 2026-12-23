/**
 * The storefront cookie notice's inventory: ONE list, rendered by CookiesClient and pinned to the code by
 * tests/unit/legal-followups-1130.test.tsx (it scans apps/web/src for every cookie / storage write and fails on a write
 * site that is not mapped to an id here). Add the entry in the SAME commit as the code that writes the cookie or key.
 * `consent`: 'none' = needed, set without asking; 'marketing' = only after Accept; 'optin' = only if the shopper ticks the box.
 */
export type CookieEntry = {
  id: string;
  /** The exact cookie or storage key, as written by the code. */
  name: string;
  kind: 'cookie' | 'local' | 'session';
  consent: 'none' | 'marketing' | 'optin';
  en: { what: string; life: string };
  ar: { what: string; life: string };
};

const YEAR = { en: '1 year', ar: 'سنة' };
const CLEARED = { en: 'until you clear your browser data', ar: 'حتى تمسح بيانات المتصفح' };
const TAB = { en: 'until you close the tab', ar: 'حتى تغلق التبويب' };

export const COOKIE_INVENTORY: readonly CookieEntry[] = [
  {
    id: 'consent',
    name: 'ebda-cookie-consent',
    kind: 'cookie',
    consent: 'none',
    en: { what: 'Remembers your choice on the cookie bar.', life: YEAR.en },
    ar: { what: 'يحفظ اختيارك في شريط الكوكيز.', life: YEAR.ar },
  },
  {
    id: 'language-cookie',
    name: 'ebda-language',
    kind: 'cookie',
    consent: 'none',
    en: { what: 'Remembers the language you picked.', life: YEAR.en },
    ar: { what: 'يحفظ اللغة التي اخترتها.', life: YEAR.ar },
  },
  {
    id: 'affiliate',
    name: 'affiliate_ref',
    kind: 'cookie',
    consent: 'marketing',
    en: {
      what: 'Set only after you press Accept. When you arrive through an affiliate link (a link with ?ref=), it keeps the referral code on this device, and the visit through the link is reported to the referrer. If you reject, or have not chosen yet, it is not set and the visit is not reported. If you press Accept on the same visit, it is set then, even if you have clicked on since. When you place an order while it is set, the code is sent with the order so the referrer is credited for it. It holds only the referral code.',
      life: '30 days',
    },
    ar: {
      what: 'لا يوضع إلا بعد أن تضغط «قبول». عندما تصل عبر رابط إحالة (رابط يحمل ?ref=) يحفظ كود الإحالة على هذا الجهاز، وتُبلَّغ الزيارة عبر الرابط إلى صاحب الرابط. وإذا رفضت، أو لم تختر بعد، فلا يوضع ولا تُبلَّغ الزيارة. وإذا ضغطت «قبول» في الزيارة نفسها فيوضع حينها، حتى لو انتقلت إلى صفحة أخرى. وعندما تُنهي طلبًا وهو موجود، يُرسَل الكود مع الطلب حتى يُحتسب لصاحب الرابط. ولا يحتوي إلا على كود الإحالة.',
      life: '30 يومًا',
    },
  },
  {
    id: 'auth',
    name: 'token, refresh_token',
    kind: 'cookie',
    consent: 'none',
    en: {
      what: 'Keep you signed in. Set only if you sign in to an account, by the Ebda Store service at api.ebda.app (not by the store page itself), and not readable by scripts on the page.',
      life: 'up to 1 year',
    },
    ar: {
      what: 'يُبقيانك مسجّلًا في حسابك. لا يوضعان إلا إذا سجّلت الدخول، وتضعهما خدمة ابدأ ستور على api.ebda.app (وليس صفحة المتجر نفسها)، ولا تستطيع نصوص الصفحة قراءتهما.',
      life: 'حتى سنة',
    },
  },
  {
    id: 'preview-draft',
    name: 'ebda-preview-draft',
    kind: 'cookie',
    consent: 'none',
    en: {
      what: 'Set only when the store owner previews unpublished changes inside the store editor, so the preview shows the draft. A shopper does not get it, and it is not readable by scripts on the page.',
      life: '1 hour',
    },
    ar: {
      what: 'لا يوضع إلا عندما يعاين صاحب المتجر تعديلات غير منشورة داخل محرر المتجر، ليعرض المعاينة المسودة. ولا يصل إلى المتسوق، ولا تستطيع نصوص الصفحة قراءته.',
      life: 'ساعة واحدة',
    },
  },
  {
    id: 'posthog',
    name: 'ph_*_posthog',
    kind: 'cookie',
    consent: 'marketing',
    en: {
      what: "Ebda AI Studio's product analytics (PostHog, hosted in the European Union). Loaded only after you press Accept. It keeps an anonymous visitor id in this cookie and in browser storage under keys that start with ph_. Your IP address is not collected.",
      life: YEAR.en,
    },
    ar: {
      what: 'تحليلات المنتج لدى ابدأ ستوديو للذكاء الاصطناعي (PostHog، مستضافة في الاتحاد الأوروبي). لا تُحمَّل إلا بعد أن تضغط «قبول». تحفظ معرّف زائر مجهولًا في هذا الملف وفي تخزين المتصفح تحت مفاتيح تبدأ بـ ph_. ولا يُجمع عنوان IP الخاص بك.',
      life: YEAR.ar,
    },
  },
  {
    id: 'saved-checkout',
    name: 'force:checkout:<store id>',
    kind: 'local',
    consent: 'optin',
    en: {
      what: 'Only if you tick "save my info" at checkout (it is off by default): a copy of the details you typed (name, phone, email, address, notes), and the number of your account if you are signed in, so the next order is quicker. It is written when you place the order with the box ticked; placing an order with the box unticked, signing out or deleting your account removes the copy. It stays on this device and is not sent anywhere by itself.',
      life: CLEARED.en,
    },
    ar: {
      what: 'فقط إذا فعّلت «احفظ بياناتي» عند الدفع (وهو غير مفعّل افتراضيًا): نسخة من البيانات التي كتبتها (الاسم والهاتف والبريد والعنوان والملاحظات)، ورقم حسابك إذا كنت مسجّل الدخول، ليكون طلبك القادم أسرع. وتُكتب عند إتمام الطلب والخانة مفعّلة، وتُزال النسخة عند إتمام طلب والخانة غير مفعّلة، أو عند تسجيل الخروج، أو عند حذف حسابك. تبقى على هذا الجهاز ولا تُرسل إلى أي جهة من تلقاء نفسها.',
      life: CLEARED.ar,
    },
  },
  {
    id: 'pending-order',
    name: 'force:pending-order:<store id>',
    kind: 'local',
    consent: 'none',
    en: {
      what: 'When you leave to pay: the numbers of the order and of its payment (up to five), so that the page you return to can say which order is waiting. No name, contact or card details.',
      life: "used for two hours only; removed when the store's page shows the payment company's answer or when you sign out, otherwise at your next online payment in this store or when you clear your browser data",
    },
    ar: {
      what: 'عند انتقالك للدفع: رقم الطلب ورقم عملية الدفع (حتى خمسة)، لتعرف الصفحة التي تعود إليها أي طلب ما زال في الانتظار. دون اسم أو بيانات تواصل أو بطاقة.',
      life: 'تُستخدم لساعتين فقط، وتُزال عندما تعرض صفحة المتجر رد شركة الدفع أو عند تسجيل الخروج، وإلا فعند دفعتك الإلكترونية التالية في هذا المتجر أو عند مسح بيانات المتصفح',
    },
  },
  {
    id: 'cart',
    name: 'ebda-store-cart:<store id>',
    kind: 'local',
    consent: 'none',
    en: {
      what: 'Your cart (products, quantities, bundles), and what is being added to it at this moment.',
      life: CLEARED.en,
    },
    ar: {
      what: 'سلتك (المنتجات والكميات والحزم)، وما تجري إضافته إليها في هذه اللحظة.',
      life: CLEARED.ar,
    },
  },
  {
    id: 'language-storage',
    name: 'ebda-language',
    kind: 'local',
    consent: 'none',
    en: { what: 'The language you picked (a second copy of the cookie).', life: CLEARED.en },
    ar: { what: 'اللغة التي اخترتها (نسخة ثانية من الملف).', life: CLEARED.ar },
  },
  {
    id: 'session-id',
    name: 'sessionId',
    kind: 'local',
    consent: 'none',
    en: {
      what: 'A random visitor id the store sends with your requests so your cart and checkout stay together. It is not your name or phone.',
      life: CLEARED.en,
    },
    ar: {
      what: 'معرّف عشوائي للزائر يرسله المتجر مع طلباتك ليبقى سلتك وطلبك معًا. وليس اسمك أو هاتفك.',
      life: CLEARED.ar,
    },
  },
  {
    id: 'signin-markers',
    name: 'csrfToken, hadSession, accessToken, refreshToken',
    kind: 'local',
    consent: 'none',
    en: {
      what: 'Used only if you sign in: a request-protection token and a sign-in marker. Signing in itself uses cookies that scripts on the page cannot read. An older sign-in on iPhone or iPad may still keep two sign-in tokens here until your next visit moves them into those cookies, and then they are removed.',
      life: CLEARED.en,
    },
    ar: {
      what: 'لا تُستخدم إلا إذا سجّلت الدخول: رمز حماية الطلبات وعلامة تسجيل الدخول. تسجيل الدخول نفسه بيشتغل بملفات ارتباط نصوص الصفحة مبتقدرش تقراها. ولو دخولك قديم على الآيفون أو الآيباد ممكن يفضل هنا رمزين للدخول لحد زيارتك الجاية، وبعدها بتتنقل للملفات دي وبتتمسح من هنا.',
      life: CLEARED.ar,
    },
  },
  {
    id: 'compare',
    name: 'compareProducts:<store id>',
    kind: 'local',
    consent: 'none',
    en: { what: 'The products in your compare list.', life: CLEARED.en },
    ar: { what: 'المنتجات في قائمة المقارنة.', life: CLEARED.ar },
  },
  {
    id: 'push',
    name: 'push-dismissed, push-subscribed',
    kind: 'local',
    consent: 'none',
    en: {
      what: 'Remember that you closed the notifications prompt or turned notifications on.',
      life: CLEARED.en,
    },
    ar: { what: 'تحفظ أنك أغلقت طلب الإشعارات أو فعّلتها.', life: CLEARED.ar },
  },
  {
    id: 'purchase-guard',
    name: 'force:purchase-pixel-fired:<order id>',
    kind: 'local',
    consent: 'marketing',
    en: {
      what: 'Only if ad measurement is on (after Accept): remembers that an order was already counted, so a refresh does not count it twice.',
      life: CLEARED.en,
    },
    ar: {
      what: 'فقط إذا كان قياس الإعلانات يعمل (بعد القبول): تحفظ أن الطلب احتُسب فعلًا، فلا يُحتسب مرتين إذا حدّثت الصفحة.',
      life: CLEARED.ar,
    },
  },
  {
    id: 'tab-state',
    name: 'checkout draft, promo code, last list, order view token, pending verification email, cart restore token',
    kind: 'session',
    consent: 'none',
    en: {
      what: 'Short-lived notes for what you are doing in this tab, kept in this tab only and never sent anywhere by themselves: the checkout form draft (it holds the name, phone, email and address you have typed so far), the number of the account it belongs to if you are signed in, a coupon code you applied, the list you came from, a token to view your order, the email waiting for verification, and a cart-restore token from a reminder link.',
      life: TAB.en,
    },
    ar: {
      what: 'ملاحظات قصيرة العمر لما تفعله في هذا التبويب، تبقى في هذا التبويب فقط ولا تُرسل إلى أي جهة من تلقاء نفسها: مسودة نموذج الدفع (وفيها الاسم والهاتف والبريد والعنوان الذي كتبته حتى الآن)، ورقم الحساب الذي تخصه المسودة إذا كنت مسجّل الدخول، وكود الخصم الذي طبّقته، والقائمة التي جئت منها، ورمز عرض طلبك، والبريد المنتظر للتحقق، ورمز استعادة السلة من رابط التذكير.',
      life: TAB.ar,
    },
  },
];
