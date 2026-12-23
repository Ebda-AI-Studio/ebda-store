import { BRAND } from '@ebda/shared/brand';
import { builtLooks, builtLookTemplates } from '@ebda/shared';
import type { Locale } from './site';
import {
  isLive,
  THEMES as THEME_LIST,
  type CapabilityId,
  type CardId,
  type ThemeId,
} from './capability-registry';

/** Template and look counts come from the looks registry, never typed. */
const TEMPLATE_COUNT = builtLookTemplates().length;
const LOOK_COUNT = builtLooks().length;

/** The free store address shown in copy: the store zone is the ONE setting (BRAND.hosts.storeZone). */
export const FREE_STORE_HOST = `yourname.${BRAND.hosts.storeZone}`;

/**
 * What Ebda Store can do, for /features and the home capabilities section. Every entry is
 * backed by code (evidence paths in .superpowers/marketing-report.md); anything not provable
 * from the repo is left out. Plan notes follow the one plan catalogue (plans.ts /
 * packages/shared plan-limits + plan-baselines): custom domain is on every plan, cart recovery,
 * loyalty starts at Growth, multi-warehouse and affiliates are Business.
 *
 * ONE ITEM PER CAPABILITY: a capability appears once on the whole page. Search (Egyptian/Franco
 * understanding, AI search words, search insights) is one item; so are AI writing and
 * cart recovery. tests/unit/marketing-capability-registry.test.tsx fails on a repeated title/concept.
 */
export interface CapabilityCopy {
  /** Short card title. */
  t: string;
  /** One to three full sentences. */
  d: string;
  /** Plan names, rendered after the "Available on" label. */
  plan?: string;
  /** A full sentence about plans/limits, rendered as is (no label in front of it). */
  note?: string;
  /** A part of this capability that is not live yet: its text, shown with the coming badge while `needs` is coming. */
  soon?: { needs: CapabilityId; text: string };
}

export type { CapabilityId, CardId } from './capability-registry';

export interface ThemeCopy {
  /** Plain h2 (no eyebrow). */
  title: string;
  /** One short line under the heading. */
  lead: string;
}

/** Order = order on /features: the AI theme first, with every AI capability exactly once. */
export const THEMES = THEME_LIST;

/** Every capability card on /features, in page order. */
export const CAPABILITY_IDS: readonly CardId[] = THEMES.flatMap(t => t.ids);

export const THEME_COPY: Record<Locale, Record<ThemeId, ThemeCopy>> = {
  ar: {
    ai: {
      title: 'الذكاء الاصطناعي في ابدأ ستور',
      lead: 'بيكتب عنوان منتجك في جوجل، والبحث بيفهم المعنى. وإنت اللي بتراجع وتحفظ.',
    },
    store: {
      title: 'متجرك وشكله',
      lead: 'اختار شكل متجرك وظبّطه بنفسك، وابدأ بيع على لينك مجاني أو على دومينك.',
    },
    sell: {
      title: 'بيع وسوّق',
      lead: 'رجّع العميل اللي مشي، وكلّمه بعد الشراء، وكافئه عشان يرجع تاني.',
    },
    orders: {
      title: 'طلباتك',
      lead: 'باركود لكل طلب. والمخازن والبيع بالجملة في باقة الأعمال، وربط متجرك بأدواتك في باقتَي النمو والأعمال.',
    },
    payment: {
      title: 'الدفع زي ما عميلك متعود',
      lead: 'كاش وإنستاباي من أول يوم، والكارت والمحفظة بحسابك إنت.',
    },
    delivery: {
      title: 'توصيل طلباتك',
      lead: 'اشحن مع شركات الشحن في مصر، أو وصّل بنفسك.',
    },
    pricing: {
      title: 'سعر من غير مفاجآت',
      lead: 'اشتراك واضح، ومفيش حاجة بتتاخد من طلباتك.',
    },
  },
  en: {
    ai: {
      title: 'AI in Ebda Store',
      lead: 'It writes your product’s Google title, and search understands meaning. You review and save.',
    },
    store: {
      title: 'Your store and its design',
      lead: 'Pick how your store looks, tune it yourself, and sell from a free link or your own domain.',
    },
    sell: {
      title: 'Sell and market',
      lead: 'Win back shoppers who left, talk to them after they buy, and reward them for coming back.',
    },
    orders: {
      title: 'Your orders',
      lead: 'A barcode on every order. Warehouses and wholesale are in the Business plan; connecting your tools is in Growth and Business.',
    },
    payment: {
      title: 'Payment, the way shoppers pay in Egypt',
      lead: 'Cash and InstaPay from day one; cards and wallets on your own account.',
    },
    delivery: {
      title: 'Delivering your orders',
      lead: 'Ship with carriers in Egypt, or deliver yourself.',
    },
    pricing: {
      title: 'Pricing with no surprises',
      lead: 'A clear subscription, and nothing taken from your orders.',
    },
  },
};

export const CAPABILITIES: Record<Locale, Record<CardId, CapabilityCopy>> = {
  ar: {
    ai: {
      t: 'الذكاء الاصطناعي بيكتب عنوان منتجك في جوجل',
      d: 'بضغطة واحدة بيكتب عنوان المنتج ووصفه في جوجل بالعربي والإنجليزي، وبيترجم نص المنتج بين العربي والإنجليزي. بتقرا اللي اتكتب وتعدّله لو محتاج، وبعدين تحفظه.',
      note: 'مشمول في كل الباقات المدفوعة، في حدود الاستخدام العادل.',
    },
    search: {
      t: 'بحث بيفهم المصري',
      d: 'عميلك بيكتب زي ما بيتكلم: بالعامية المصرية أو بالإنجليزي، والبحث بيفهم أشكال الحروف زي أ وا وه وة، وبيلاقي المنتج حتى لو الكتابة مش مظبوطة. كل منتج بياخد لوحده كلمات بحث بالمصري والإنجليزي وأشهر أخطاء الكتابة، وتقدر تعدّلها. وتشوف عملاءك بحثوا عن إيه، وإيه اللي مالقوش له نتيجة، عشان تضيف المنتج الناقص.',
    },
    seo: {
      t: 'متجرك جاهز لجوجل ولمساعدي الذكاء الاصطناعي',
      d: 'اللينكات القديمة بتودّي للجديدة، والأسئلة الشائعة منظّمة. وكل متجر ليه ملف عن نفسه وقائمة منتجات محدّثة، يقراهم مساعد الذكاء الاصطناعي.',
    },
    builder: {
      t: 'قوالب وأشكال جاهزة ومحرر صفحات',
      d: `اختار من ${TEMPLATE_COUNT} قوالب و${LOOK_COUNT} شكل جاهز، وبعدين عدّل الألوان والصور وترتيب الأقسام من محرر صفحات بتشوف فيه التغيير قدامك على طول، من غير مبرمج.`,
    },
    domain: {
      t: 'لينك مجاني ودومين خاص بيك',
      d: `كل متجر بيطلع على لينك مجاني بالشكل ده: ${FREE_STORE_HOST}، وتقدر تربط دومينك الخاص من لوحة التحكم، وده متاح في كل الباقات.`,
    },
    cart: {
      t: 'استرجاع السلات المتروكة',
      d: 'لو عميل ساب منتجات في السلة، المتجر بيفكّره على خطوات ويرجّعه للسلة بلينك مباشر، بإشعار أو بإيميل. الإيميل بيوصل بس لو العميل وافق وهو بيدفع، حتى لو زائر من غير حساب.',
      plan: 'باقتَي النمو والأعمال',
    },
    emails: {
      t: 'إيميلات الطلبات بتتبعت لوحدها',
      d: 'تأكيد الطلب، والشحن، والاسترجاع، ونجاح الدفع أو فشله، وطلب تقييم بعد الاستلام، كلها بتتبعت لعميلك بالعربي أو الإنجليزي بشكل متناسق مع شكل متجرك.',
    },
    campaigns: {
      t: 'حملات إيميل لمشتركيك',
      d: 'اكتب رسالة تسويقية بالعربي والإنجليزي وابعتها لمشتركي نشرتك اللي وافقوا على استلامها.',
      plan: 'باقتَي النمو والأعمال',
    },
    loyalty: {
      t: 'نقاط ولاء ومكافآت إحالة وعمولة مسوّقين',
      d: 'العميل بيكسب نقاط على كل جنيه بيصرفه، وعلى التسجيل والتقييم وعيد الميلاد والإحالة، وبيترقى بين أربع مستويات. وللمتاجر الكبيرة برنامج مسوّقين بعمولة بتحددها إنت.',
      note: 'النقاط في باقتَي النمو والأعمال، وبرنامج المسوّقين في باقة الأعمال.',
    },
    reviews: {
      t: 'تقييمات العملاء',
      d: 'العميل بيقيّم المنتج بعد ما يستلمه، وإنت بتراجع التقييمات قبل ما تظهر في المتجر.',
    },
    cashinstapay: {
      t: 'كاش وإنستاباي من أول يوم',
      d: 'عميلك يدفع كاش عند الاستلام أو بإنستاباي.',
    },
    shipping: {
      t: 'اشحن مع شركات في مصر أو وصّل بنفسك',
      d: 'اربط شركات الشحن اللي بتخدم مصر بمتجرك، أو وصّل الطلبات بنفسك.',
    },
    payments: {
      t: 'كارت ومحفظة بحسابك إنت',
      d: 'الكارت والمحفظة بحسابك إنت في Paymob أو Kashier أو FawryPay.',
    },
    warehouse: {
      t: 'أكتر من مخزن وأوامر شراء',
      d: 'لو عندك أكتر من مخزن، تابع المخزون في كل واحد، واعمل أوامر شراء من الموردين، وامسح باركود المنتجات.',
      plan: 'باقة الأعمال',
    },
    barcodes: {
      t: 'باركود للطلبات وبوليصة تغليف',
      d: 'كل طلب ليه باركود تمسحه فيفتح الطلب على طول، وبتختار شكله من أشكال مميزة. وفيه بوليصة تغليف عليها الباركود وطباعة بالجملة.',
    },
    b2b: {
      t: 'بيع بالجملة',
      d: 'أسعار بتقل مع زيادة الكمية، ومجموعات عملاء، وحد أدنى للطلب، وموافقة منك على تاجر الجملة قبل ما يشتري.',
      plan: 'باقة الأعمال',
    },
    webhooks: {
      t: 'اربط متجرك بأدواتك التانية',
      d: 'لما يحصل حاجة في متجرك زي طلب جديد، المتجر بيبعت إشعار للأداة اللي تحددها، فتقدر توصّله بنظام المحاسبة أو الشحن أو أي أداة بتشتغل بيها.',
      plan: 'باقتَي النمو والأعمال',
    },
    commission: {
      t: 'صفر عمولة على طلباتك',
      d: 'بتدفع الاشتراك بس، من غير عمولة على أي طلب في أي باقة. رسوم بوابة الدفع بتتحسب منفصلة لو العميل دفع أونلاين.',
    },
  },
  en: {
    ai: {
      t: 'The AI writes your product’s Google title',
      d: 'With one click it writes a product’s Google title and description in Arabic and English, and translates the product’s text between Arabic and English. You read what it wrote, edit it if needed, then save it.',
      note: 'Included in every paid plan, within fair-use limits.',
    },
    search: {
      t: 'Search that understands Egyptian Arabic',
      d: 'Your shoppers type the way they talk: in Egyptian Arabic or in English. Search understands letter variants such as أ/ا and ه/ة, and still finds the product when the spelling is not exact. Every product gets its own search words in Egyptian Arabic and English plus the common misspellings, and you can edit them. You also see what shoppers searched for and found nothing, so you can add the missing product.',
    },
    seo: {
      t: 'Ready for Google and AI assistants',
      d: 'Old links lead to the new ones, and common questions are laid out clearly. Every store also has a file about itself and an up-to-date product list that AI assistants can read.',
    },
    builder: {
      t: 'Templates, ready-made looks and a page builder',
      d: `Pick from ${TEMPLATE_COUNT} templates and ${LOOK_COUNT} ready-made looks, then change colours, photos and the order of sections in a page builder where you see every change as you make it. No developer needed.`,
    },
    domain: {
      t: 'A free address and your own domain',
      d: `Every store gets a free ${FREE_STORE_HOST} address, and you can connect your own domain from the dashboard. A custom domain is available on every plan.`,
    },
    cart: {
      t: 'Abandoned-cart recovery',
      d: 'When a shopper leaves items in the cart, the store reminds them in steps and sends them back to the cart with a direct link, by notification or by email. Emails only go out when the shopper agreed at checkout, guests included.',
      plan: 'Growth and Business plans',
    },
    emails: {
      t: 'Order emails that send themselves',
      d: 'Order confirmation, shipping, refunds, payment success or failure and a review request after delivery all go to your customer in Arabic or English, styled to match your store.',
    },
    campaigns: {
      t: 'Email campaigns to your subscribers',
      d: 'Write a marketing email in Arabic and English and send it to newsletter subscribers who agreed to receive it.',
      plan: 'Growth and Business plans',
    },
    loyalty: {
      t: 'Loyalty points, referral rewards and affiliates',
      d: 'Customers earn points on every pound they spend and for signing up, reviewing, birthdays and referrals, and move up through four tiers. Larger stores can also run an affiliate programme with a commission you set.',
      note: 'Points are on Growth and Business, the affiliate programme on Business.',
    },
    reviews: {
      t: 'Customer reviews',
      d: 'Customers review a product after it arrives, and you moderate reviews before they appear on your store.',
    },
    cashinstapay: {
      t: 'Cash and InstaPay from day one',
      d: 'Shoppers pay cash on delivery or with InstaPay.',
    },
    shipping: {
      t: 'Ship with carriers in Egypt, or deliver yourself',
      d: 'Connect carriers that serve Egypt to your store, or deliver orders yourself.',
    },
    payments: {
      t: 'Cards and wallets on your own account',
      d: 'Card and wallet payments with your own Paymob, Kashier or FawryPay account.',
    },
    warehouse: {
      t: 'Multiple warehouses and purchase orders',
      d: 'If you keep stock in more than one place, track inventory per warehouse, raise purchase orders to suppliers and scan product barcodes.',
      plan: 'Business plan',
    },
    barcodes: {
      t: 'Order barcodes and a packing slip',
      d: 'Every order has a barcode you scan to open it straight away, in a choice of fun shapes. A packing slip carries the barcode, and you can print slips in bulk.',
    },
    b2b: {
      t: 'Wholesale selling',
      d: 'Prices that drop as quantity grows, customer groups, minimum orders, and your approval of a wholesale buyer before they can order.',
      plan: 'Business plan',
    },
    webhooks: {
      t: 'Connect your store to your other tools',
      d: 'When something happens in your store, such as a new order, it notifies the tool you choose, so you can connect it to your accounting, shipping or any other tool you work with.',
      plan: 'Growth and Business plans',
    },
    commission: {
      t: '0% commission on your orders',
      d: 'You pay the subscription only, with no commission on any order on any plan. Payment gateway fees are separate when a customer pays online.',
    },
  },
};

/** More, smaller things that are real, as one compact list on /features. */
export const MORE: Record<Locale, { title: string; items: string[] }> = {
  ar: {
    title: 'وكمان',
    items: [
      'كوبونات وعروض، وتقدر تستهدف بيها مجموعات عملاء',
      'مرتجعات من لوحة التحكم',
      'حسابات للفريق بصلاحيات',
      'تدخّل منتجاتك كلها مرة واحدة من ملف إكسيل',
      'تركّب بيكسل Meta وTikTok على متجرك',
      'موديلات 3D والواقع المعزز لمنتجاتك في كل الباقات',
      'لوحة تحكم بتتثبّت على الموبايل وتبعتلك إشعار مع كل طلب',
    ],
  },
  en: {
    title: 'And also',
    items: [
      'Coupons and promotions, which can target customer groups',
      'Returns handled from the dashboard',
      'Team accounts with roles',
      'Add all your products at once from an Excel sheet',
      'Add your Meta and TikTok pixels to your store',
      '3D product models and AR on every plan',
      'A dashboard you install on your phone that notifies you of every order',
    ],
  },
};

export interface FeaturesFaqItem {
  q: string;
  /** Answer when the item is live (or has no `needs`). */
  a: string;
  /** When set, the answer depends on this capability's status. */
  needs?: CapabilityId;
  /** Answer while `needs` is still coming. */
  aSoon?: string;
}

const FAQ_ITEMS: Record<Locale, FeaturesFaqItem[]> = {
  ar: [
    {
      q: 'هل ابدأ ستور فيه قوالب وتصميمات جاهزة؟',
      a: `أيوه. فيه ${TEMPLATE_COUNT} قوالب و${LOOK_COUNT} شكل جاهز، وتقدر تعدّل الألوان والصور والأقسام من محرر الصفحات.`,
    },
    {
      q: 'أقدر أربط دومين خاص بيا؟',
      a: `أيوه، في كل الباقات. ولو مش عايز دلوقتي، متجرك بيشتغل على لينك مجاني ${FREE_STORE_HOST}.`,
    },
    {
      q: 'البحث بيفهم العامية المصرية؟',
      a: 'أيوه. العميل يكتب "كوتشي" أو "جزمة" أو بالإنجليزي، والبحث بيفهم أشكال الحروف، وكل منتج بياخد كلمات بحث بالذكاء الاصطناعي تقدر تعدّلها.',
    },
    {
      q: 'فيه استرجاع للسلات المتروكة؟',
      needs: 'cart',
      a: 'أيوه، في باقتَي النمو والأعمال. المتجر بيفكّر العميل على خطوات بالإيميل (لو وافق وهو بيدفع، حتى كزائر)، وبإشعار.',
      aSoon:
        'أيوه، في باقتَي النمو والأعمال. المتجر بيفكّر العميل على خطوات بإشعار. والتذكير بالإيميل جاي قريبًا.',
    },
    {
      q: 'فيه نقاط ولاء وبرنامج إحالة؟',
      a: 'أيوه. نقاط الولاء والمستويات ومكافآت الإحالة في باقتَي النمو والأعمال، وبرنامج المسوّقين بالعمولة في باقة الأعمال.',
    },
    {
      q: 'فيه حملات إيميل لمشتركي النشرة؟',
      needs: 'campaigns',
      a: 'أيوه، في باقتَي النمو والأعمال. إيميلات الطلبات (تأكيد وشحن واسترجاع وطلب تقييم) شغالة في كل الباقات.',
      aSoon:
        'إيميلات الطلبات (تأكيد وشحن واسترجاع وطلب تقييم) شغالة في كل الباقات. وحملات الإيميل للمشتركين جاية قريبًا في باقتَي النمو والأعمال.',
    },
    {
      q: 'أقدر أربط متجري بأدوات تانية؟',
      needs: 'webhooks',
      a: 'أيوه، في باقتَي النمو والأعمال. المتجر بيبعت إشعار للأداة اللي تحددها لما يحصل حاجة زي طلب جديد.',
      aSoon:
        'ده جاي قريبًا في باقتَي النمو والأعمال. مفيش متجر تطبيقات، لكن هتقدر توصّل متجرك بأدواتك.',
    },
    {
      q: 'فيه باركود للطلبات؟',
      needs: 'barcodes',
      a: 'أيوه. كل طلب ليه باركود بأشكال مميزة تختار منها، وبوليصة تغليف عليها الباركود وطباعة بالجملة.',
      aSoon:
        'جاي قريبًا: باركود لكل طلب بأشكال مميزة تختار منها، وبوليصة تغليف عليها الباركود وطباعة بالجملة.',
    },
    {
      q: 'أقدر أبيع بالجملة لتجار؟',
      needs: 'b2b',
      a: 'أيوه، في باقة الأعمال: أسعار بتقل مع الكمية، ومجموعات عملاء، وحد أدنى للطلب، وموافقة منك على تاجر الجملة.',
      aSoon:
        'جاي قريبًا في باقة الأعمال: أسعار بتقل مع الكمية، ومجموعات عملاء، وحد أدنى للطلب، وموافقة منك على تاجر الجملة. لحد ما ينزل مفيش قوائم أسعار جملة.',
    },
    {
      q: 'الذكاء الاصطناعي مشمول في السعر؟',
      a: 'أيوه، أدوات الذكاء الاصطناعي مشمولة في الباقات المدفوعة، ضمن حدود الاستخدام العادل، ومن غير اشتراك منفصل.',
    },
    {
      q: 'فيه عمولة على الطلبات؟',
      a: 'لأ، صفر عمولة في كل الباقات. بتدفع الاشتراك بس، وبوابة الدفع بتاخد رسومها لو العميل دفع أونلاين.',
    },
    {
      q: 'إيه اللي لسه مش موجود؟',
      a: 'مفيش متجر تطبيقات، ولا محرر أكواد مخصص، ولا نقطة بيع POS، ولا متجر بعملات متعددة.',
    },
  ],
  en: [
    {
      q: 'Does Ebda Store have templates and ready-made designs?',
      a: `Yes. There are ${TEMPLATE_COUNT} templates and ${LOOK_COUNT} ready-made looks, and you can change colours, photos and sections in the page builder.`,
    },
    {
      q: 'Can I connect my own domain?',
      a: `Yes, on every plan. If you would rather wait, your store runs on a free ${FREE_STORE_HOST} address.`,
    },
    {
      q: 'Does search understand Egyptian Arabic?',
      a: 'Yes. A shopper can type "كوتشي", "جزمة" or English, search understands letter variants, and every product gets AI search words that you can edit.',
    },
    {
      q: 'Does it recover abandoned carts?',
      needs: 'cart',
      a: 'Yes, on the Growth and Business plans. The store reminds shoppers in steps by email (when they opted in at checkout, guests included) and by notification.',
      aSoon:
        'Yes, on the Growth and Business plans. The store reminds shoppers in steps by notification. Reminder emails are coming soon.',
    },
    {
      q: 'Is there loyalty and a referral programme?',
      a: 'Yes. Loyalty points, tiers and referral rewards are on Growth and Business, and the affiliate programme with commission is on Business.',
    },
    {
      q: 'Can I send email campaigns to newsletter subscribers?',
      needs: 'campaigns',
      a: 'Yes, on Growth and Business. Automatic order emails (confirmation, shipping, refunds, review request) work on every plan.',
      aSoon:
        'Automatic order emails (confirmation, shipping, refunds, review request) work on every plan. Email campaigns to subscribers are coming soon on Growth and Business.',
    },
    {
      q: 'Can I connect my store to other tools?',
      needs: 'webhooks',
      a: 'Yes, on Growth and Business. The store notifies the tool you choose when something happens, such as a new order.',
      aSoon:
        'This is coming soon on Growth and Business. There is no app marketplace, but you will be able to connect your store to your tools.',
    },
    {
      q: 'Are there order barcodes?',
      needs: 'barcodes',
      a: 'Yes. Every order has a barcode in a choice of fun shapes, and a packing slip carries it, with bulk printing.',
      aSoon:
        'Coming soon: a barcode on every order in a choice of fun shapes, and a packing slip that carries it, with bulk printing.',
    },
    {
      q: 'Can I sell wholesale to businesses?',
      needs: 'b2b',
      a: 'Yes, on the Business plan: prices that drop with quantity, customer groups, minimum orders, and your approval of a wholesale buyer.',
      aSoon:
        'Coming soon on the Business plan: prices that drop with quantity, customer groups, minimum orders, and your approval of a wholesale buyer. Until it ships there are no wholesale price lists.',
    },
    {
      q: 'Is AI included in the price?',
      a: 'Yes. The AI tools are included in the paid plans, within fair-use limits, with no separate subscription.',
    },
    {
      q: 'Is there a commission on orders?',
      a: 'No. It is 0% on every plan. You pay the subscription, and the payment gateway charges its own fee when a customer pays online.',
    },
    {
      q: 'What is not there yet?',
      a: 'There is no app marketplace, no custom code editor, no point-of-sale and no multi-currency store.',
    },
  ],
};

/** The FAQ for a locale, with each answer resolved against the registry (live vs coming). */
export function featuresFaq(locale: Locale): { q: string; a: string }[] {
  return FAQ_ITEMS[locale].map(i => ({
    q: i.q,
    a: i.needs && !isLive(i.needs) && i.aSoon ? i.aSoon : i.a,
  }));
}

export const FEATURES_PAGE: Record<
  Locale,
  {
    title: string;
    desc: string;
    h1: string;
    lead: string;
    planLabel: string;
    faqTitle: string;
    cta: string;
    homeTitle: string;
    homeLead: string;
    homeAll: string;
  }
> = {
  ar: {
    title: 'مميزات ابدأ ستور',
    desc: 'قوالب ومحرر صفحات، دومين خاص، ذكاء اصطناعي، بحث بالعامية المصرية، متجر جاهز لجوجل، استرجاع سلات، نقاط ولاء، تقييمات، تحليلات، ودفع وشحن للسوق المصري. صفر عمولة.',
    h1: 'كل اللي ابدأ ستور بيعمله.',
    lead: 'ده اللي موجود فعلًا النهاردة في ابدأ ستور من ابدأ ستوديو للذكاء الاصطناعي. وكل حاجة لسه مش موجودة مكتوبة بصراحة تحت.',
    planLabel: 'متاح في',
    faqTitle: 'أسئلة عن المميزات',
    cta: 'افتح متجرك',
    homeTitle: 'مش متجر بسيط وبس.',
    homeLead:
      'ده غير الدفع والشحن والسلات المتروكة ونقاط الولاء. كله في باقة واحدة وبصفر عمولة، وتفاصيل الباقات في اللي بعده.',
    homeAll: 'شوف كل المميزات',
  },
  en: {
    title: 'Ebda Store features',
    desc: 'Templates, page builder, custom domain, AI tools, Egyptian Arabic search, SEO, cart recovery, loyalty, reviews, analytics, payments and shipping. 0% commission.',
    h1: 'Everything Ebda Store does.',
    lead: 'This is what exists in Ebda Store today, from Ebda AI Studio. What is not there yet is listed honestly below.',
    planLabel: 'Available on',
    faqTitle: 'Questions about features',
    cta: 'Open your store',
    homeTitle: 'More than a simple store.',
    homeLead:
      'On top of payments and shipping, cart recovery and loyalty points. All of it in one plan, at 0% commission; the plans come next.',
    homeAll: 'See all features',
  },
};
