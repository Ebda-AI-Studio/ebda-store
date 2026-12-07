/**
 * The copy of the Marketing service line (Ruling SERVICES-IA-1; Design and Events left this site under STUDIO-SERVICES-1: the studio offers software, AI and marketing only), condensed from the rebuilt sub-brand sites
 * (Ebda-AI-Studio/ebda-sites PR #2). One entry per line, Arabic (Egyptian) first, then English, same shape. NO prices, clients, numbers
 * or testimonials are claimed. The service lists, the benefits are confirmed by Ahmad (2026-11-09); the rest of the
 * wording (FAQ, process steps, lists, next steps, closing and hero lines) is APPROVED by Ahmad (2026-11-10, Ruling SERVICES-COPY-APPROVED-1)
 * and live in production (repo variable EBDA_SERVICE_LINES=on; lib/service-lines.ts). All images are generated and captioned "illustrative".
 */
export type LineId = 'marketing';
export type Td = { t: string; d: string };
type LineCopy = {
  tagline: string;
  alt: { hero: string; a: string; b: string };
  hero: { h1: string; lead: string; cta: string };
  what: {
    statement: string;
    groups: { id: string; title: string; intro: string; items: Td[] }[];
  };
  how: { statement: string; steps: Td[]; getLabel: string; get: string[] };
  path: { label: string; statement: string; items: Td[] };
  why: {
    statement: string;
    edgeLabel: string;
    points: Td[];
    notLabel: string;
    not: string[];
  };
  faq: { q: string; a: string }[];
  next: Td[];
  closer: { h: string; p: string };
};
type LineContent = {
  id: LineId;
  images: { hero: string; a: string; b: string };
  ar: LineCopy;
  en: LineCopy;
};

/** The studio's service lines: marketing only now (moved here from BRAND.serviceLines when ebda.app dropped them, Ruling MKT-1130-SERVICES-1). */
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
    images: {
      hero: 'marketing-hero',
      a: 'marketing-podcast',
      b: 'marketing-print',
    },
    ar: {
      tagline: 'تسويق وإعلان وإنتاج محتوى',
      alt: {
        hero: 'ستوديو تصوير صغير: كاميرا على حامل قدام ترابيزة عليها فناجين فخار وصينية نحاس، وإضاءة سوفت بوكس.',
        a: 'ركن تسجيل بودكاست فيه ميكروفونين على مكتب خشب وسماعات ولمبة نحاس منورة.',
        b: 'بوسترات وفلايرات مطبوعة بأشكال هندسية دهبي وعاجي متفرشة على ترابيزة رخام.',
      },
      hero: {
        h1: 'محتوى وإعلانات بتجيبلك عملاء، وأرقام بتقولك إيه اللي نفع',
        lead: 'إحنا فريق تسويق وإنتاج من ابدأ ستوديو للذكاء الاصطناعي. بنخطط معاك، وبنصوّر ونكتب ونصمم، وبنشغّل إعلاناتك، وبنرد على كل عميل بيسأل على واتساب.',
        cta: 'احكيلنا عن مشروعك',
      },
      what: {
        statement:
          'أربع حاجات بنمسكها معاك من أولها لآخرها، عشان التسويق يبقى شغل واحد مترابط مش حتت متفرقة.',
        groups: [
          {
            id: 'strategy',
            title: 'الاستراتيجية',
            intro: 'قبل ما نصرف جنيه على إعلان، بنعرف إنت رايح فين ومين اللي هيشتري منك.',
            items: [
              {
                t: 'خطط واستراتيجيات التسويق',
                d: 'خطة مكتوبة فيها الهدف والجمهور والقنوات والميزانية، ورقم واضح نقيس بيه النتيجة.',
              },
              {
                t: 'تحليل SWOT',
                d: 'بنحط نقط قوتك وضعفك والفرص والمخاطر قدامك، عشان تعرف تبدأ منين.',
              },
              {
                t: 'شخصيات العملاء',
                d: 'بنرسم صورة واضحة لعميلك: بيدوّر على إيه، وبيقلق من إيه، وبيقرر إزاي.',
              },
            ],
          },
          {
            id: 'content',
            title: 'المحتوى والإنتاج',
            intro:
              'فريق واحد بيكتب ويصوّر ويصمم ويعمل مونتاج، فكل اللي بينزل باسمك شكله وصوته واحد.',
            items: [
              {
                t: 'صناعة المحتوى',
                d: 'أفكار وكتابة وجدول نشر لكل منصة، ومحتوى جاهز ينزل في ميعاده.',
              },
              {
                t: 'التصوير الفوتوغرافي',
                d: 'صور منتجات وأماكن وفريق شغل، بإضاءة وكادر مدروسين.',
              },
              {
                t: 'التصوير بالفيديو',
                d: 'إعلانات قصيرة وتغطيات وفيديوهات للسوشيال، بفريق ومعدات على قد المشروع.',
              },
              {
                t: 'التصميم الجرافيكي',
                d: 'بوستات وهوية بصرية وعروض تقديمية بشكل متناسق يشبه شركتك.',
              },
              {
                t: 'الفلايرز والمطبوعات',
                d: 'فلايرات وبروشورات جاهزة للطباعة أو للنشر أونلاين.',
              },
              {
                t: 'المونتاج',
                d: 'تقطيع وإيقاع وتلوين وترجمة على الشاشة، لحد ما الفيديو يبقى جاهز للنشر.',
              },
              {
                t: 'هندسة ومونتاج الصوت',
                d: 'تنضيف الصوت وضبط مستواه وموسيقى وتعليق صوتي لأي فيديو أو بودكاست.',
              },
              {
                t: 'البودكاست',
                d: 'من فكرة البرنامج والضيوف للتسجيل والمونتاج والنشر.',
              },
            ],
          },
          {
            id: 'ads',
            title: 'الإعلانات وشراء الميديا',
            intro:
              'بنحط فلوس الإعلان في المكان اللي بيجيب نتيجة، وبنوريك الأرقام من غير لف ودوران.',
            items: [
              {
                t: 'إعلانات رقمية',
                d: 'حملات على السوشيال ميديا ومحركات البحث، بأكتر من نسخة للإعلان عشان نعرف أنهي فيهم أحسن.',
              },
              {
                t: 'إعلانات مطبوعة',
                d: 'إعلانات للجرايد والمجلات واللافتات بنفس روح حملتك الرقمية.',
              },
              {
                t: 'شراء الميديا',
                d: 'بنحجز المساحات الإعلانية ونتابعها يوم بيوم، وننقل الميزانية للي شغال.',
              },
              {
                t: 'تقارير واضحة',
                d: 'تقرير بسيط بالأرقام المهمة بس: صرفت كام، وجالك كام عميل، والعميل كلفك كام.',
              },
            ],
          },
          {
            id: 'conversations',
            title: 'محادثات العملاء',
            intro: 'الإعلان بيجيب الرسالة، وإحنا بنضمن إن كل رسالة يتردّ عليها.',
            items: [
              {
                t: 'رد على كل عميل على واتساب',
                d: 'من خلال ابدأ شات، كل عميل محتمل بيسأل بيلاقي رد، حتى بالليل وفي الإجازات.',
              },
              {
                t: 'أتمتة التسويق',
                d: 'رسايل متابعة وتذكير بتتبعت لوحدها في الوقت المناسب، فمحدش بيتنسي.',
              },
              {
                t: 'ربط الإعلان بالمحادثة',
                d: 'بنعرف كل محادثة جت من أنهي إعلان، فتعرف الإعلان اللي بيجيب بيع فعلًا.',
              },
            ],
          },
        ],
      },
      how: {
        statement: 'بنبدأ بهدف واضح ورقم نقيس بيه، وبعدين ننتج وننشر، وكل أسبوع نشوف الأرقام سوا.',
        steps: [
          {
            t: 'بنسمعك ونفهم هدفك',
            d: 'بنقعد معاك ونفهم شغلك وعميلك، ونتفق على هدف واحد واضح ورقم نقيس بيه.',
          },
          {
            t: 'نكتب الخطة',
            d: 'بنرجعلك بخطة فيها القنوات والمحتوى والميزانية والجدول، وتعدّل عليها لحد ما تبقى مرتاح لها.',
          },
          {
            t: 'ننتج المحتوى',
            d: 'بنكتب ونصوّر ونصمم ونعمل المونتاج، وبنبعتلك كل حاجة توافق عليها قبل ما تنزل.',
          },
          {
            t: 'نطلق الحملات',
            d: 'بننشر ونشغّل الإعلانات، وكل رسالة بتيجي بيتردّ عليها على واتساب.',
          },
          {
            t: 'نقيس ونعدّل',
            d: 'كل أسبوع بنشوف الأرقام سوا، نكمّل على اللي نفع ونوقف اللي ما نفعش.',
          },
        ],
        getLabel: 'هتاخد إيه',
        get: [
          'خطة مكتوبة بهدف ورقم واضح',
          'جدول نشر تعرف منه إيه اللي نازل وإمتى',
          'محتوى بتوافق عليه قبل ما ينزل',
          'تقرير أسبوعي بالأرقام المهمة بس',
          'كل رسالة من عميل يتردّ عليها',
          'شخص واحد مسؤول عن مشروعك تكلمه في أي وقت',
        ],
      },
      path: {
        label: 'من الإعلان للبيع',
        statement: 'كل عميل بيمشي في طريق واحد واضح، وإحنا ماسكين كل محطة فيه.',
        items: [
          {
            t: 'الإعلان',
            d: 'إعلان متصمم لعميلك بالظبط، على المنصة اللي هو موجود عليها.',
          },
          {
            t: 'المحادثة',
            d: 'العميل بيسأل على واتساب وبيلاقي رد على طول.',
          },
          {
            t: 'المتابعة',
            d: 'رسايل متابعة بتتبعت لوحدها لحد ما يقرر.',
          },
          {
            t: 'البيع',
            d: 'بنحوّلك العميل الجاهز يشتري، أو اللي محتاجك شخصيًا.',
          },
          {
            t: 'التقرير',
            d: 'بتعرف الإعلان ده جاب كام محادثة وكام بيع.',
          },
        ],
      },
      why: {
        statement:
          'الذكاء الاصطناعي والبرامج عندنا جزء من الشغل نفسه، فإنت بتاخد إنتاج أسرع وأرقام أوضح.',
        edgeLabel: 'اللي بيفرق',
        points: [
          {
            t: 'إنتاج أسرع',
            d: 'أدوات الذكاء الاصطناعي بتسرّع الأفكار والكتابة والمونتاج، فبتاخد محتوى أكتر في وقت أقل، والجودة بيراجعها فريقنا بنفسه.',
          },
          {
            t: 'أرقام واضحة',
            d: 'بنربط الإعلانات والمحادثات والمبيعات ببعض، فتعرف كل جنيه راح فين وجاب إيه.',
          },
          {
            t: 'ولا رسالة بتضيع',
            d: 'العملاء اللي بيسألوا على واتساب بيلاقوا رد على طول، والمتابعة بتحصل لوحدها.',
          },
          {
            t: 'فريق واحد',
            d: 'الخطة والمحتوى والإعلان والمحادثات عند فريق واحد، فمفيش تضارب ولا لف بين شركات.',
          },
          {
            t: 'بنقولك الحقيقة',
            d: 'لو حاجة مش نافعة بنقولك ونوقفها، بدل ما نكمّل نصرف فيها.',
          },
        ],
        notLabel: 'اللي مش هنعمله',
        not: [
          'مش هنوعدك بأرقام مش هنقدر نقيسها',
          'مش هنشتري متابعين أو تفاعل وهمي',
          'مش هننشر حاجة باسمك من غير موافقتك',
          'مش هنخبّي عنك الأرقام اللي مش عاجباك',
        ],
      },
      faq: [
        {
          q: 'ممكن آخد خدمة واحدة بس؟',
          a: 'أكيد. ممكن تاخد تصوير بس، أو إعلانات بس، أو نمسكلك التسويق كله. بنقترح عليك اللي يناسب هدفك وميزانيتك.',
        },
        {
          q: 'التكلفة بتبقى كام؟',
          a: 'التكلفة بتختلف حسب الخدمات وحجم الشغل. بعد أول مكالمة بنبعتلك عرض سعر مكتوب بالجنيه المصري، ومفيش أي تكلفة إلا بعد ما توافق.',
        },
        {
          q: 'ميزانية الإعلانات داخلة في السعر؟',
          a: 'لأ. ميزانية الإعلانات بتتدفع للمنصات الإعلانية، وأتعابنا منفصلة عنها، وده بيبقى مكتوب بوضوح في العرض.',
        },
        {
          q: 'إمتى هشوف نتيجة؟',
          a: 'أول محتوى بيبقى جاهز بعد ما نتفق على الخطة. أما النتيجة في المبيعات فبتحتاج وقت تختلف مدته حسب السوق، وبنوريك الأرقام كل أسبوع من أول يوم.',
        },
        {
          q: 'الذكاء الاصطناعي هو اللي بيعمل المحتوى؟',
          a: 'الذكاء الاصطناعي بيساعدنا نسرّع الأفكار والمسودات والمونتاج، لكن الكتابة النهائية والتصوير والمراجعة بيعملهم فريقنا. ومفيش حاجة بتنزل من غير ما إنت توافق عليها.',
        },
        {
          q: 'الرد على واتساب بيشتغل إزاي؟',
          a: 'بنستخدم ابدأ شات عشان نرد على الرسايل اللي بتيجي من إعلاناتك، ونحوّل لك أي عميل جاهز يشتري أو محتاج رد منك شخصيًا.',
        },
        {
          q: 'بتشتغلوا مع شركات بره القاهرة؟',
          a: 'أيوة. التخطيط والمتابعة بيحصلوا أونلاين، والتصوير بنتفق على مكانه وميعاده.',
        },
      ],
      next: [
        {
          t: 'بنقرا رسالتك',
          d: 'حد من الفريق بيقرا رسالتك بنفسه ويرد عليك.',
        },
        {
          t: 'مكالمة قصيرة',
          d: 'بنتكلم مع بعض عشان نفهم هدفك وجمهورك.',
        },
        {
          t: 'عرض مكتوب',
          d: 'بنبعتلك خطة وعرض سعر بالجنيه المصري تراجعهم براحتك.',
        },
      ],
      closer: {
        h: 'جاهز تبدأ؟',
        p: 'ابعتلنا سطرين عن شغلك وهدفك، وهنرجعلك باقتراح واضح للخطوة الجاية.',
      },
    },
    en: {
      tagline: 'Marketing, advertising and content production',
      alt: {
        hero: 'A small photo studio: a camera on a tripod facing a table with ceramic cups on a brass tray, lit by a softbox.',
        a: 'A podcast recording corner with two microphones on a wooden desk, headphones and a glowing brass lamp.',
        b: 'Printed posters and flyers with gold and ivory geometric shapes laid out on a stone table.',
      },
      hero: {
        h1: 'Content and ads that bring you customers, and numbers that show what worked',
        lead: 'We are the marketing and production team of Ebda AI Studio. We plan with you, shoot, write and design, run your ads, and answer every customer who asks on WhatsApp.',
        cta: 'Tell us about your project',
      },
      what: {
        statement:
          'Four things we run with you end to end, so your marketing works as one connected effort, not scattered pieces.',
        groups: [
          {
            id: 'strategy',
            title: 'Strategy',
            intro:
              'Before a pound goes into an ad, we know where you are heading and who will buy from you.',
            items: [
              {
                t: 'Marketing plans and strategies',
                d: 'A written plan with the goal, audience, channels and budget, and a clear number to measure the result.',
              },
              {
                t: 'SWOT analysis',
                d: 'Your strengths, weaknesses, opportunities and threats laid out, so you know where to start.',
              },
              {
                t: 'Customer personas',
                d: 'A clear picture of your customer: what they look for, what worries them and how they decide.',
              },
            ],
          },
          {
            id: 'content',
            title: 'Content and production',
            intro:
              'One team writes, shoots, designs and edits, so everything published in your name looks and sounds the same.',
            items: [
              {
                t: 'Content creation',
                d: 'Ideas, writing and a posting calendar for each platform, with content ready on time.',
              },
              {
                t: 'Photography',
                d: 'Product, place and team photography with considered light and framing.',
              },
              {
                t: 'Videography',
                d: 'Short ads, event coverage and social videos, with a crew and kit sized to the project.',
              },
              {
                t: 'Graphic design',
                d: 'Posts, visual identity and presentations that look consistent and look like you.',
              },
              {
                t: 'Flyers and print',
                d: 'Flyers and brochures ready for print or for sharing online.',
              },
              {
                t: 'Video editing',
                d: 'Cutting, pacing, colour and on-screen captions until the video is ready to publish.',
              },
              {
                t: 'Sound editing',
                d: 'Clean, balanced audio, music and voice-over for any video or podcast.',
              },
              {
                t: 'Podcasts',
                d: 'From the show idea and guests to recording, editing and publishing.',
              },
            ],
          },
          {
            id: 'ads',
            title: 'Advertising and media buying',
            intro: 'We put ad money where it brings results, and show you the numbers plainly.',
            items: [
              {
                t: 'Digital ads',
                d: 'Social and search campaigns, with several versions of each ad so we learn which one works.',
              },
              {
                t: 'Printed ads',
                d: 'Newspaper, magazine and signage ads that carry the same idea as your digital campaign.',
              },
              {
                t: 'Media buying',
                d: 'We book the ad space, follow it day by day and move budget to what performs.',
              },
              {
                t: 'Clear reports',
                d: 'A short report with only the numbers that matter: what you spent, how many customers came and what each one cost.',
              },
            ],
          },
          {
            id: 'conversations',
            title: 'Customer conversations',
            intro: 'Ads bring the messages; we make sure every one of them gets an answer.',
            items: [
              {
                t: 'Every lead answered on WhatsApp',
                d: 'Through Ebda Chat, every potential customer who asks gets a reply, including at night and on holidays.',
              },
              {
                t: 'Marketing automation',
                d: 'Follow-ups and reminders sent on their own at the right moment, so no one is forgotten.',
              },
              {
                t: 'Ads linked to conversations',
                d: 'We know which ad each conversation came from, so you can see which ads actually sell.',
              },
            ],
          },
        ],
      },
      how: {
        statement:
          'We start with a clear goal and a number to measure it by, then produce and publish, and review the numbers with you every week.',
        steps: [
          {
            t: 'We listen and agree the goal',
            d: 'We learn your business and your customer, and agree one clear goal and a number to measure it by.',
          },
          {
            t: 'We write the plan',
            d: 'You get a plan with channels, content, budget and schedule, and adjust it until you are happy with it.',
          },
          {
            t: 'We produce the content',
            d: 'We write, shoot, design and edit, and send you everything to approve before it goes out.',
          },
          {
            t: 'We launch the campaigns',
            d: 'We publish and run the ads, and every message that comes in is answered on WhatsApp.',
          },
          {
            t: 'We measure and adjust',
            d: 'Every week we look at the numbers together, keep what worked and stop what did not.',
          },
        ],
        getLabel: 'What you get',
        get: [
          'A written plan with a clear goal and number',
          'A posting calendar that shows what goes out and when',
          'Content you approve before it is published',
          'A weekly report with only the numbers that matter',
          'An answer for every customer message',
          'One person responsible for your project, reachable any time',
        ],
      },
      path: {
        label: 'From ad to sale',
        statement: 'Every customer follows one clear path, and we look after every stop on it.',
        items: [
          {
            t: 'The ad',
            d: 'An ad made for your exact customer, on the platform where they are.',
          },
          {
            t: 'The conversation',
            d: 'The customer asks on WhatsApp and gets an answer straight away.',
          },
          {
            t: 'The follow-up',
            d: 'Follow-up messages go out on their own until they decide.',
          },
          {
            t: 'The sale',
            d: 'We hand you the customer who is ready to buy, or who needs you personally.',
          },
          {
            t: 'The report',
            d: 'You see how many conversations and sales that ad brought.',
          },
        ],
      },
      why: {
        statement:
          'AI and software are part of how we work, so you get faster production and clearer numbers.',
        edgeLabel: 'What is different',
        points: [
          {
            t: 'Faster production',
            d: 'AI tools speed up ideas, writing and editing, so you get more content in less time, and our team checks the quality itself.',
          },
          {
            t: 'Clear numbers',
            d: 'We connect ads, conversations and sales, so you can see where every pound went and what it brought back.',
          },
          {
            t: 'No message lost',
            d: 'Customers who ask on WhatsApp get an answer straight away, and follow-ups happen on their own.',
          },
          {
            t: 'One team',
            d: 'Plan, content, ads and conversations sit with one team, so nothing contradicts and nothing falls between agencies.',
          },
          {
            t: 'We tell you the truth',
            d: 'If something is not working we say so and stop it, rather than keep spending on it.',
          },
        ],
        notLabel: 'What we will not do',
        not: [
          'Promise numbers we cannot measure',
          'Buy followers or fake engagement',
          'Publish anything in your name without your approval',
          'Hide the numbers you do not like',
        ],
      },
      faq: [
        {
          q: 'Can I take just one service?',
          a: 'Yes. You can take photography only, ads only, or have us run all your marketing. We suggest what fits your goal and budget.',
        },
        {
          q: 'How much does it cost?',
          a: 'It depends on the services and the amount of work. After the first call we send a written quote in Egyptian pounds, and nothing is charged until you agree.',
        },
        {
          q: 'Is the ad budget included in your price?',
          a: 'No. The ad budget is paid to the ad platforms and our fee is separate. The quote states both clearly.',
        },
        {
          q: 'When will I see results?',
          a: 'The first content is ready once we agree the plan. Sales results take a time that depends on your market, and we show you the numbers every week from day one.',
        },
        {
          q: 'Does AI make the content?',
          a: 'AI helps us speed up ideas, drafts and editing, but the final writing, the shoots and the review are done by our team. Nothing is published without your approval.',
        },
        {
          q: 'How do WhatsApp replies work?',
          a: 'We use Ebda Chat to answer the messages your ads bring in, and hand you any customer who is ready to buy or needs you personally.',
        },
        {
          q: 'Do you work with businesses outside Cairo?',
          a: 'Yes. Planning and follow-up happen online, and we agree the place and date of any shoot with you.',
        },
      ],
      next: [
        {
          t: 'We read your message',
          d: 'A person on the team reads it and replies to you.',
        },
        {
          t: 'A short call',
          d: 'We talk to understand your goal and your audience.',
        },
        {
          t: 'A written proposal',
          d: 'You get a plan and a quote in Egyptian pounds to review in your own time.',
        },
      ],
      closer: {
        h: 'Ready to start?',
        p: 'Send us two lines about your business and your goal, and we will come back with a clear next step.',
      },
    },
  },
};
