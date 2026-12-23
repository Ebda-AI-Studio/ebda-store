/**
 * The customer reads are untrusted (names are shopper text), so the engine accepts no amount from them: "your best customer spent 5,230 EGP" was
 * cut and the turn failed. The SUMS those reads returned are the store's own, so they are offered back for this turn, for a sentence about a
 * customer only (`aboutACustomer`): never for one about a plan, a fee or shipping. Kept in memory for one request; nothing here is logged.
 */
import {
  foldArabic,
  type BindingSource,
  type ToolSpec,
  type TurnCtx,
} from '@ebda/shared/smart-layer';

const CUSTOMER_READS = new Set(['list_customers', 'get_customer']);
// The money fields by name, never a count or a phone.
const MONEY_KEY = /^(?:totalSpent|avgOrderValue|total)$/;
// as the read hands it over ("5,230.50 EGP", money.ts moneyText)
const MONEY_TEXT = /^(\d[\d,]*(?:\.\d+)?) [A-Z]{3}$/;

const SPEAKS_OF_A_CUSTOMER =
  /\b(?:customers?|clients?|buyers?|shoppers?|spent|bought|purchased|paid)\b|عميل|عملاء|زبون|زباين|مشتري|اشتري|دفع|صرف/;
const SPEAKS_OF_OUR_OR_THE_STORES_CHARGES =
  /\b(?:plans?|subscri\w*|shipping|ships?|deliver\w*|fees?|commission|refunds?|polic\w*|price[ds]?|pricing|month\w*|year\w*|charges?|costs?|minimum|tax(?:es)?)\b|باقه|باقات|خطه|اشتراك|شحن|توصيل|مصاريف|رسوم|عموله|فاتوره|استرجاع|سعر|اسعار|شهري|سنوي|الشهر|السنه|تكلف|ضريب|ضرايب|ضرائب|الحد الادني|عند الاستلام|\brenew\w*|تجديد|يجدد|يتجدد|تتجدد/;
// The windows an answer names, each with the period a read must have had. NOT "a month" / "في الشهر", which is how a charge is written.
// (a week has no preset of its own: the last 7 days or a typed range answers it)
// Matched on folded text, where typed digits are already 0-9.
const WINDOWS: ReadonlyArray<readonly [readonly string[], RegExp]> = [
  [['today'], /\btoday\b|النهارده|النهاردا|(?<!\p{L})اليوم(?!\p{L})/gu],
  [['yesterday'], /\byesterday\b|امبارح|(?<!\p{L})امس(?!\p{L})/gu],
  [
    ['last_7', 'custom'],
    /\b(?:this|last|past) week\b|\b(?:last|past) (?:7|seven) days\b|الاسبوع(?: (?:ده|دا|دي|الحالي|اللي فات|الماضي|الفايت))?|اخر (?:7|سبع|سبعه) (?:ايام|يوم)/g,
  ],
  [
    ['last_30'],
    /\b(?:last|past) (?:30|thirty) days\b|\bthe past month\b|اخر (?:30|تلاتين|ثلاثين) يوم/g,
  ],
  [
    ['last_90'],
    /\b(?:last|past) (?:90|ninety) days\b|\b(?:last|past) (?:3|three) months\b|اخر (?:90|تسعين) يوم|اخر (?:3|تلات|ثلاث) (?:شهور|اشهر)/g,
  ],
  [['last_month'], /\blast month\b|الشهر (?:اللي فات|الماضي|الفايت)/g],
  [
    ['this_month'],
    /\bthis month\b|(?:هذا|خلال) الشهر(?! (?:اللي|الماضي|الفايت))|الشهر (?:ده|دا|دي|الحالي)/g,
  ],
  [['this_year'], /\bthis year\b|السنه (?:دي|الحاليه)/g],
  // no read has it: always refused
  [['last_year'], /\blast year\b|السنه (?:اللي فاتت|الماضيه)/g],
];
// whole words only: a name is shopper text, and one that is a currency word would make every amount "about a customer"
const CURRENCY_WORD = /^(?:egp|usd|sar|aed|le|جنيه|ج)$/;
const asWords = (s: string): string => ` ${s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

function collect(value: unknown, key: string, sums: Set<string>, names: Set<string>): void {
  if (typeof value === 'string') {
    const money = MONEY_KEY.test(key) ? MONEY_TEXT.exec(value) : null;
    if (money) sums.add(money[1]!.replace(/,/g, ''));
    else if (key === 'name' && value.trim().length >= 3) {
      const name = foldArabic(value).toLowerCase().trim();
      // an answer usually says the first name alone
      for (const n of [name, name.split(/\s+/)[0]!])
        if (n.length >= 3 && !CURRENCY_WORD.test(n)) names.add(asWords(n));
    }
  } else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value))
      collect(v, Array.isArray(value) ? key : k, sums, names);
}

export function withCustomerFigures(tools: ToolSpec[]): {
  tools: ToolSpec[];
  source: () => BindingSource[];
  aboutACustomer: (sentence: string) => boolean;
  factsFor: (sentence: string) => string[];
} {
  const sums = new Set<string>();
  const names = new Set<string>();
  // the sums of each period read, so one period's figure never stands under another's name
  const byPeriod = new Map<string, Set<string>>();
  const windowsIn = (s: string) => {
    let rest = s;
    const named: Array<readonly string[]> = [];
    for (const [periods, words] of WINDOWS) {
      const next = rest.replace(words, ' ');
      if (next !== rest) named.push(periods);
      rest = next;
    }
    return { named, rest };
  };
  const aboutACustomer = (sentence: string): boolean => {
    const s = foldArabic(sentence).toLowerCase();
    const byName = [...names].some(n => asWords(s).includes(n));
    const { named, rest } = windowsIn(s);
    // the period words are let through only beside a customer's own name, and only for a period that was read
    const allowed = byName && named.every(ps => ps.some(p => byPeriod.has(p)));
    return (
      !SPEAKS_OF_OUR_OR_THE_STORES_CHARGES.test(allowed ? rest : s) &&
      (SPEAKS_OF_A_CUSTOMER.test(s) || byName)
    );
  };
  return {
    aboutACustomer,
    factsFor: sentence => {
      if (!aboutACustomer(sentence)) return [];
      const { named } = windowsIn(foldArabic(sentence).toLowerCase());
      return named.length ? named.flat().flatMap(p => [...(byPeriod.get(p) ?? [])]) : [...sums];
    },
    tools: tools.map(tool => {
      const read = tool.read;
      if (!read || !CUSTOMER_READS.has(tool.name)) return tool;
      return {
        ...tool,
        read: async (ctx: TurnCtx, args: unknown) => {
          const result = await read(ctx, args as never);
          const mine = new Set<string>();
          collect(result, '', mine, names);
          for (const sum of mine) sums.add(sum);
          const period = (result as { window?: { period?: string } } | null)?.window?.period;
          if (period) byPeriod.set(period, new Set([...(byPeriod.get(period) ?? []), ...mine]));
          return result;
        },
      };
    }),
    source: () =>
      sums.size
        ? [
            {
              kind: 'setting',
              key: 'customer-figures',
              text: { ar: 'أرقام العملاء', en: 'Customer figures' },
              values: [...sums],
            },
          ]
        : [],
  };
}
