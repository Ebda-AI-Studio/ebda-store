/**
 * "How many orders did I get today?" then "and yesterday?" (live 2026-12-07: "I don't have yesterday's order figures", in English and Arabic). The
 * engine chooses the tools and the guides from the LAST message alone, and "and yesterday?" names no subject, so no figures tool was offered. A message
 * that only moves the period (or starts with "and / what about" and names no subject) is handed to the engine together with the question it continues.
 * The journal keeps the merchant's own words ({@link withMerchantWords}): the chat never shows a message they did not type.
 */
import { BUDGET, maskText, scopeCheck, type SmartLayerAdapter } from '@ebda/shared/smart-layer';
import { foldArabic } from '@ebda/shared/smart-layer';
import { asksForChangeNow } from './answer-finish';
import { questionLocale } from './ai-guard';

const CONNECT =
  /^(?:and|what about|how about|ok(?:ay)? and|then|طب و?|طيب و?|و(?=\S)|(?:tab|tayeb|tayyeb)\s+(?:w|we|wa)?|(?:w|we|wa)(?=\s))\s*/i;
const FRANCO_PERIOD =
  /\b(?:embare7|embareh|imbare7|mbare7|enaharda|naharda|elnaharda|osbo3|esbo3|shahr|elshahr|fat|faat|elly|abl|awel|youm|yom|sana)\b/gi;
const PERIOD_EN =
  /\b(?:today|yesterday|the day before(?: yesterday)?|(?:this|last|previous|past|the)?\s*(?:\d+\s*)?(?:days?|weeks?|months?|years?)(?:\s+before(?: that| it)?)?|last|this|before|for|in|on|the|that|it)\b/gi;
const PERIOD_AR =
  /(?:^|\s)(?:ال|و|ب|ل)*(?:نهارده|نهارد|انهارده|يوم|ايام|امبارح|اسبوع|شهر|سنه|فات|اللي|قبله|قبلها|قبل|كده|ده|دي|اول|اخر|\d+|في|من|عن)(?=\s|$)/g;
const SUBJECT =
  /طلب|اوردر|مبيعات|بعت|عميل|عملاء|منتج|مخزون|كوبون|خصم|دومين|فاتور|شحن|توصيل|سعر|\b(?:orders?|sales|revenue|customers?|products?|stock|coupons?|domain|invoices?|shipping|price|talab\w*|mabe3at|montag\w*|3omala)\b/i;

/** True for a message that has no subject of its own and continues the question before it. */
// pq-allow(unused-export): asserted by tests/unit/assistant-follow-up.test.ts
export function isFollowUp(text: string): boolean {
  const t = foldArabic(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t || t.split(' ').length > 8 || SUBJECT.test(t)) return false;
  const connected = CONNECT.test(t);
  const rest = t.replace(CONNECT, '');
  // each period word may share its space with the next one: two passes
  const bare = (s: string): string =>
    s
      .replace(PERIOD_AR, ' ')
      .replace(PERIOD_AR, ' ')
      .replace(PERIOD_EN, ' ')
      .replace(FRANCO_PERIOD, ' ');
  const left = bare(rest)
    .replace(/\b(?:el|le|w|we|wa|and|about|what)\b/g, ' ')
    .trim();
  if (!left) return rest.trim() !== '' && /\p{L}/u.test(rest);
  return (
    connected &&
    /^(?:and|what about|how about|طب|طيب|tab|tayeb)/.test(t) &&
    t.split(' ').length <= 5
  );
}

type Turn = { role: string; maskedText: string };
/** The question a follow-up continues: the caller's latest message that is a question of its own. Never a request for a change, never a refused one. */
// pq-allow(unused-export): asserted by tests/unit/assistant-follow-up.test.ts
export async function continuedQuestion(text: string, turns: Turn[]): Promise<string | null> {
  if (!isFollowUp(text)) return null;
  for (const t of [...turns].reverse()) {
    if (t.role !== 'merchant' || isFollowUp(t.maskedText)) continue;
    if (asksForChangeNow(t.maskedText)) return null;
    return (await scopeCheck(t.maskedText)).verdict === 'ok' ? t.maskedText : null;
  }
  return null;
}

/**
 * The subject of a Franco question in Arabic letters. The engine's converter reads digits and a few words, so "fen el montagat bta3ty" and "kam order
 * gali" matched no product or order tool. Only the noun is added, in a line of its own; the merchant's words stay as typed.
 */
const FRANCO_NOUNS: Array<[RegExp, string]> = [
  [/\b(?:el)?(?:talab\w*|orders?|order\w*)\b/i, 'الطلبات'],
  [/\b(?:el)?(?:montag\w*|mntg\w*|products?)\b/i, 'المنتجات'],
  [/\b(?:el)?(?:makhzo\w*|makhzan|mkhzn|stock)\b/i, 'المخزون'],
  [/\b(?:el)?(?:3omala\w*|3ameel|3amil|customers?)\b/i, 'العملاء'],
  [/\b(?:el)?(?:mabe3at|mabi3at|sales)\b/i, 'المبيعات'],
  [/\b(?:el)?(?:khasm|5asm|coupons?|kobon\w*)\b/i, 'كوبون خصم'],
  [/\b(?:el)?(?:tawse+l|tawsil|shahn|sha7n)\b/i, 'الشحن والتوصيل'],
  [/\b(?:el)?(?:fatora|fatoora|fawateer|invoices?)\b/i, 'الفاتورة'],
  [/\b(?:el)?(?:domain|domen)\b/i, 'الدومين'],
];
function withArabicNouns(text: string, locale: 'ar' | 'en', asked = text): string {
  if (locale !== 'ar' || /[؀-ۿ]/.test(asked)) return text;
  const nouns = FRANCO_NOUNS.filter(([re]) => re.test(asked)).map(([, ar]) => ar);
  const out = nouns.length ? `${text}\n(${nouns.join('، ')})` : text;
  return out.length <= BUDGET.inputChars ? out : text;
}

/** What the engine gets for this message, and the language the answer is in. */
export async function turnText(
  text: string,
  uiLocale: 'ar' | 'en',
  loadTurns: () => Promise<Turn[]>
): Promise<{ text: string; locale: 'ar' | 'en' }> {
  const own = questionLocale(text, uiLocale);
  if (!isFollowUp(text)) return { text: withArabicNouns(text, own), locale: own };
  const before = await continuedQuestion(text, await loadTurns().catch(() => []));
  if (!before) return { text, locale: own };
  // "w embare7?" is too short to be recognised as Franco by itself
  const franco = text.search(FRANCO_PERIOD) >= 0 || /^\s*(?:w|we|wa|tab|tayeb)\s/i.test(text);
  const locale = franco ? 'ar' : own;
  const joined =
    locale === 'ar'
      ? withArabicNouns(`${text}\n(تكملة لسؤالي اللي قبله، نفس الموضوع: ${before})`, locale, before)
      : `${text}\n(This continues my question before it, same subject: ${before})`;
  return { text: joined.length <= BUDGET.inputChars ? joined : text, locale };
}

/** The adapter with a journal that records what the merchant typed, not the joined text. */
export function withMerchantWords(a: SmartLayerAdapter, typed: string): SmartLayerAdapter {
  const storage = new Proxy(a.storage, {
    get(target, key) {
      const v = Reflect.get(target, key) as unknown;
      if (typeof v !== 'function') return v;
      if (key !== 'appendTurn') return v.bind(target) as unknown;
      return (r: Parameters<typeof target.appendTurn>[0]) =>
        target.appendTurn(
          // a row the engine replaced by a fixed placeholder is left as the engine wrote it
          r.role === 'merchant' && r.maskedText.includes('\n(')
            ? { ...r, maskedText: maskText(typed) }
            : r
        );
    },
  });
  return { ...a, storage };
}
