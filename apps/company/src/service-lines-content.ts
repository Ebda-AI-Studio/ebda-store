/**
 * The copy of the Marketing page (STUDIO-SERVICES-1: the studio offers software, AI and marketing; Design and Events left this site).
 * ONE place for the list: `MARKETING.items` feeds the marketing page, the services index and the About page. Ahmad may still change the
 * list (2026-12-07 working list: a plan; content; paid ads; replying to customers), so edit it here and nothing else.
 * NO prices, guarantees, client names or numbers we cannot prove. Examples are of work we could do, never of a past client.
 * Arabic (Egyptian) first, then English, same shape.
 */
export type LineId = 'marketing';
type Item = { t: string; d: string; ex: string };
type Step = { t: string; d: string };
type LineCopy = {
  /** what the Services index shows under the name, and the serviceType in structured data */
  summary: string;
  hero: { h1: string; lead: string };
  /** "For example:" */
  example: string;
  items: Item[];
  how: { h: string; steps: Step[] };
  faq: { q: string; a: string }[];
  closer: { h: string; p: string; cta: string };
};
type LineContent = { id: LineId; ar: LineCopy; en: LineCopy };

/** The studio's service lines: marketing only now. */
export const SERVICE_LINES = [
  {
    id: 'marketing',
    ar: 'التسويق',
    en: 'Marketing',
    nameAr: 'ابدأ ماركتنج',
    nameEn: 'Ebda Marketing',
  },
] as const;

export const SERVICE_LINE_CONTENT: Record<LineId, LineContent> = {
  marketing: {
    id: 'marketing',
    ar: {
      summary: 'خطة تسويق، ومحتوى، وإعلانات، وردّ على العملاء.',
      hero: {
        h1: 'تسويق تعرف هو جاب إيه.',
        lead: 'خطة، ومحتوى، وإعلانات، وردّ على كل عميل بيسأل. كله من مكان واحد.',
      },
      example: 'مثلًا:',
      items: [
        {
          t: 'خطة تسويق',
          d: 'تعرف هتصرف فين وليه، وإيه الرقم اللي هتقيس بيه إن الخطة نفعت.',
          ex: 'محل ملابس يقرر يركّز الشهر ده على إنستجرام، ويعرف هيقيس نجاحه بإيه.',
        },
        {
          t: 'محتوى: صور وفيديو وبوستات',
          d: 'كل اللي بينزل باسمك شكله وكلامه واحد، وانت توافق عليه قبل ما ينزل.',
          ex: 'مطعم نصوّر أكله ونكتب له بوستات الأسبوع.',
        },
        {
          t: 'إعلانات مدفوعة',
          d: 'فلوس الإعلان تتصرف في المكان اللي بيجيب نتيجة، وتشوف الأرقام من غير لف ودوران.',
          ex: 'محل أثاث بيعلن عن مجموعة واحدة، ويعرف كام واحد سأل عنها.',
        },
        {
          t: 'الرد على العملاء',
          d: 'كل عميل بيسأل على واتساب يلاقي رد، وأي حد جاهز يشتري يتحوّل لفريقك.',
          ex: 'عميل بيسأل عن المقاسات على واتساب ويلاقي رد، من غير ما حد عندك يسيب شغله.',
        },
      ],
      how: {
        h: 'بنشتغل إزاي',
        steps: [
          { t: 'نسمعك', d: 'تحكيلنا عن شغلك وعميلك، ونتفق على هدف واحد واضح.' },
          {
            t: 'نكتب الخطة',
            d: 'نرجعلك بخطة قصيرة فيها القنوات والمحتوى والميزانية، وتعدّل عليها.',
          },
          {
            t: 'ننفّذ',
            d: 'نكتب ونصوّر ونصمم ونشغّل الإعلانات، وانت توافق على كل حاجة قبل ما تنزل.',
          },
          {
            t: 'نتابع الأرقام معاك',
            d: 'نشوف سوا اللي نفع ونكمّل عليه، واللي ما نفعش نوقفه.',
          },
        ],
      },
      faq: [
        {
          q: 'ممكن آخد حاجة واحدة بس؟',
          a: 'أكيد. ممكن تاخد تصوير بس، أو إعلانات بس، أو نمسكلك التسويق كله. بنقترح عليك اللي يناسب هدفك.',
        },
        {
          q: 'التكلفة بتبقى كام؟',
          a: 'بتختلف حسب اللي محتاجه. بعد أول مكالمة بنبعتلك عرض مكتوب بالجنيه المصري، وانت اللي تقرر.',
        },
        {
          q: 'ميزانية الإعلانات داخلة في السعر؟',
          a: 'لأ. ميزانية الإعلانات بتتدفع للمنصات الإعلانية، وأتعابنا منفصلة عنها، وده بيبقى مكتوب بوضوح في العرض.',
        },
        {
          q: 'الذكاء الاصطناعي هو اللي بيعمل المحتوى؟',
          a: 'بيساعدنا نسرّع الأفكار والمسودات والمونتاج. لكن الكتابة النهائية والتصوير والمراجعة بيعملهم ناس مش أدوات، ومفيش حاجة بتنزل من غير ما انت توافق عليها.',
        },
      ],
      closer: {
        h: 'احكيلنا عن شغلك.',
        p: 'بكلامك العادي. وهنرد عليك خلال يوم عمل.',
        cta: 'تواصل معانا',
      },
    },
    en: {
      summary: 'A marketing plan, content, ads, and replies to customers.',
      hero: {
        h1: 'Marketing where you can see what it brought in.',
        lead: 'A plan, content, ads, and a reply for every customer who asks. All from one place.',
      },
      example: 'For example:',
      items: [
        {
          t: 'A marketing plan',
          d: 'You know where the money goes and why, and which number tells you the plan worked.',
          ex: 'a clothes shop decides to focus on Instagram this month, and knows what it will measure.',
        },
        {
          t: 'Content: photos, video and posts',
          d: 'Everything that goes out in your name looks and sounds like you, and you approve it first.',
          ex: 'we photograph a restaurant’s food and write its posts for the week.',
        },
        {
          t: 'Paid ads',
          d: 'Ad money goes where it brings results, and you see the numbers plainly.',
          ex: 'a furniture shop advertises one range and sees how many people asked about it.',
        },
        {
          t: 'Replying to customers',
          d: 'Every customer who asks on WhatsApp gets a reply, and anyone ready to buy is passed to your team.',
          ex: 'a customer asks about sizes on WhatsApp and gets an answer, without anyone on your team dropping their work.',
        },
      ],
      how: {
        h: 'How we work',
        steps: [
          {
            t: 'We listen',
            d: 'You tell us about your business and your customer, and we agree on one clear goal.',
          },
          {
            t: 'We write the plan',
            d: 'We come back with a short plan: channels, content and budget. You change what you want.',
          },
          {
            t: 'We make it',
            d: 'We write, shoot, design and run the ads, and you approve everything before it goes out.',
          },
          {
            t: 'We follow the numbers with you',
            d: 'We look together at what worked and keep going with it. What did not work, we stop.',
          },
        ],
      },
      faq: [
        {
          q: 'Can I take just one thing?',
          a: 'Of course. You can take only photography, only ads, or let us run all of your marketing. We suggest what fits your goal.',
        },
        {
          q: 'How much does it cost?',
          a: 'It depends on what you need. After the first call we send you a written offer in Egyptian pounds, and you decide.',
        },
        {
          q: 'Is the ad budget included in the price?',
          a: 'No. The ad budget is paid to the ad platforms. Our fee is separate, and the offer says so plainly.',
        },
        {
          q: 'Does AI make the content?',
          a: 'It helps us speed up ideas, drafts and editing. The final writing, shooting and checking are done by people, not tools, and nothing goes out until you approve it.',
        },
      ],
      closer: {
        h: 'Tell us about your business.',
        p: 'In your own words. We reply within one working day.',
        cta: 'Contact us',
      },
    },
  },
};
