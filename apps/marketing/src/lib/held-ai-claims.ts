/**
 * AI wording the public site does NOT say today (AI platform verification and search-and-ai-live audits, 2026-12-07).
 * Every feature below stays in the product; only the public claim is held back until a live run proves it.
 * NOTHING imports this file into a page: it is the record, so putting a claim back is one move.
 * To put one back: add its card id to CardId + REGISTRY + THEMES (capability-registry.ts), paste its copy into CAPABILITIES
 * (capabilities.ts), run `npm run llms-full -w @ebda/marketing`, and delete the row here. `proof` says what must be seen first.
 */
// pq-allow(unused-export): the record is read only by tests/unit/marketing-ai-claims-safe.test.tsx, by design (no page imports it)
export interface HeldClaim {
  id: string;
  where: string;
  proof: string;
  ar: { t: string; d: string; plan?: string; note?: string };
  en: { t: string; d: string; plan?: string; note?: string };
}

// pq-allow(unused-export): the record is read only by tests/unit/marketing-ai-claims-safe.test.tsx, by design (no page imports it)
export const HELD_AI_CLAIMS: readonly HeldClaim[] = [
  {
    id: 'assistant',
    where: '/features card, llms files, pricing table row, llms.txt pricing line',
    proof:
      'A live call from a real assistant with an issued key that reads orders or products (the key needs the owner step-up, so the owner does it).',
    ar: {
      t: 'اقرا طلباتك ومنتجاتك من مساعد ذكاء اصطناعي',
      d: 'وصّل مساعدك الذكي بمتجرك بمفتاح من المتجر، واسأله عن طلباتك ومنتجاتك بدل ما تفتح لوحة التحكم.',
      plan: 'باقتَي النمو والأعمال',
    },
    en: {
      t: 'Read your orders and products from an AI assistant',
      d: 'Connect your own AI assistant to your store with a key from the store, and ask it about your orders and products instead of opening the dashboard.',
      plan: 'Growth and Business plans',
    },
  },
  {
    id: 'accounting',
    where: '/features card, llms files, compare "AI tools" cell',
    proof:
      'A supplier receipt photo uploaded on a test store that becomes a draft expense, and one margin or cost alert seen with its explanation.',
    ar: {
      t: 'حساباتك بتخلص أسرع',
      d: 'صوّر إيصال المورّد وارفعه، فيتحوّل لمصروف مسودة جاهز تراجعه. ولما هامش الربح ينزل أو التكاليف تقفز أو الإيرادات تقع أو المرتجعات تزيد، بيجيلك تنبيه مع شرح بالعربي والإنجليزي.',
      note: 'قراءة إيصالات المورّدين في باقتَي النمو والأعمال.',
    },
    en: {
      t: 'Your books close faster',
      d: 'Snap a photo of a supplier receipt and upload it, and it becomes a draft expense for you to review. When your margin drops, costs jump, revenue falls or refunds rise, you get an alert explained in Arabic and English.',
      note: 'Receipt reading is on the Growth and Business plans.',
    },
  },
  {
    id: 'inventory',
    where: '/features card, llms files, compare "AI tools" cell',
    proof:
      'Reorder suggestions seen on a store with sales, with a reason that agrees with the numbers (QA 2026-11-19 found days of cover contradicting the text), and one dead-stock flag.',
    ar: {
      t: 'مخزونك بيقولك تعمل إيه',
      d: 'اقتراحات إعادة الطلب: بيحسب سرعة بيع كل منتج وبيقولك إمتى تطلب وكام، ومعاه السبب. والمنتجات الراكدة بتتعلّم لوحدها ومعاها نص جاهز لعرض تصفية.',
      note: 'إيميل التنبيه لما منتج يقرب يخلص في باقتَي النمو والأعمال.',
    },
    en: {
      t: 'Your stock tells you what to do',
      d: 'Reorder suggestions: it works out how fast each product sells and tells you when to reorder and how much, with the reason. Slow-moving products are flagged on their own, with ready-made clearance copy.',
      note: 'The low-stock warning email is on the Growth and Business plans.',
    },
  },
  {
    id: 'analytics',
    where: '/features card, llms files, compare "AI tools" cell',
    proof:
      'The two explanation lines above the numbers seen on a store with data, in both languages.',
    ar: {
      t: 'أرقام متجرك بتتشرح',
      d: 'اعرف إيه اللي بيتباع وإيراداتك، وسطرين بالعربي والإنجليزي فوق لوحة الأرقام بيشرحوا إيه اللي اتغيّر. والمنتجات اللي بتتباع مع بعض بتظهر للعميل في صفحة المنتج والسلة. مستوى التفاصيل بيزيد مع الباقة.',
    },
    en: {
      t: 'Your numbers explain themselves',
      d: 'See what sells and your revenue, with two lines in Arabic and English above your numbers explaining what changed. Products that sell together show up for shoppers on the product page and in the cart. The level of detail grows with the plan.',
    },
  },
  {
    id: 'instapay',
    where: '/features card, llms files',
    proof:
      'The upload read live (amount and date read, 2026-12-07) is not enough: the shopper must see a result and the merchant must see the receipt before this reads true.',
    ar: {
      t: 'إيصال إنستاباي بيتقري لوحده',
      d: 'الإيصال اللي العميل بيرفعه بيتقري لوحده، فمحدش يضطر يكتب بيانات التحويل.',
    },
    en: {
      t: 'InstaPay receipts read themselves',
      d: 'The receipt a customer uploads is read automatically, so nobody types the transfer details.',
    },
  },
  {
    id: 'ai-writing-rest',
    where: '/features "AI" card, compare "AI tools" cell',
    proof:
      'Each of these seen working live on a test store: product descriptions, categories, tags, image alt text, a whole-store bulk run (not run in the audits), and FAQ drafts that answer instead of repeating policy boilerplate.',
    ar: {
      t: 'كتابة وترجمة وتحسين بالذكاء الاصطناعي',
      d: 'بيكتب وصف المنتجات ويترجمها عربي وإنجليزي، ويجهّز عناوين وأوصاف لمحركات البحث، وأسئلة شائعة، وتصنيفات ووسوم (تاجات)، ونص بديل للصور، لمنتج واحد أو لمتجرك كله. إنت اللي بتراجع وتنشر.',
    },
    en: {
      t: 'AI that writes, translates and optimises',
      d: 'It writes product descriptions and translates them between Arabic and English, and drafts search-engine titles and descriptions, FAQs, categories, tags and image alt text, for one product or your whole store. You review and publish.',
    },
  },
  {
    id: 'seo-visibility',
    where: '/features SEO card title ("visibility in AI answers")',
    proof:
      'A real assistant answer that cites a store, seen once. The discovery files themselves are proven live and stay.',
    ar: { t: 'SEO وظهور في إجابات الذكاء الاصطناعي', d: '' },
    en: { t: 'SEO and visibility in AI answers', d: '' },
  },
];
