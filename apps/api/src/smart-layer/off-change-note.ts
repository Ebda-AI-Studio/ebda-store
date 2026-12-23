/**
 * The merchant asked for a change the assistant does not make (proven-changes.ts): the answer says so in fixed words and links the screen where they do it. Written by
 * the server, not left to the model: with the tool off the model has nothing to call and could only guess, or say the question is not covered.
 */
import {
  asksForChange,
  foldArabic,
  selectTools,
  type RegistryView,
  type Segment,
  type ToolSpec,
} from '@ebda/shared/smart-layer';

const SAY = {
  ar: 'التغيير ده مش بيتعمل من الشات، ومفيش حاجة اتغيّرت. تقدر تعمله بنفسك من الشاشة دي: ',
  en: 'I cannot make this change from the chat, and nothing was changed. You can do it yourself on this screen: ',
} as const;
/** The words fit a change that is on and one that is off equally well, often on the same screen: only the merchant knows which one they meant. */
const SAY_IF = {
  ar: 'مفيش حاجة اتغيّرت. لو تقصد تغيير مش بيتعمل من الشات، تقدر تعمله بنفسك من الشاشة دي: ',
  en: 'Nothing was changed. If you mean a change that I do not make from the chat, you can make it yourself on this screen: ',
} as const;
/** Sorts before every tool name, and the matcher reads no word in it. */
const FIRST = '0 ';

type Reply = { status: string; segments: Segment[]; previews: unknown[] };

/** "Check my stock now" starts something, but "check", "scan" and "run" are no change verbs of the engine. A question about a check, or about one product, is not a start. */
const STOCK_CHECK = 'stock_scan_start';
const START_EN = [
  /(?:^|(?:please|now|you|to|and|then)\s+)(?:re-?)?scan\s.*(?:stock|inventory)/,
  /(?:^|(?:please|now|you|to|and|then)\s+)(?:re-?)?check\s.*(?:stock|inventory).*\s(?:now|again)(?![a-z])/,
  /(?:^|(?:please|now|you|to|and|then)\s+)(?:re-?run|run|start|repeat)\s.*(?:stock|inventory|reorder).*(?:scan|check)/,
];
const START_AR = [
  /(?<![ء-ي])[اهت]فحص(?:لي)?\s.*(?:المخزون|مخزوني|البضاعه|بضاعتي|الراكد)/,
  /(?<![ء-ي])(?:[اهت]?شغل|ابدا|اعمل|كرر)(?:لي)?\s.*فحص.*(?:مخزون|بضاعه|راكد|الطلب)/,
];
function asksForStockCheck(text: string): boolean {
  const plain = text.replace(/[ً-ٰٟـ]/g, '').trim();
  if (!asksForChange(`set ${plain}`)) return false; // with a change verb in front, only a how-to question is still "no"
  const en = plain.toLowerCase();
  const ar = foldArabic(plain);
  return START_EN.some(r => r.test(en)) || START_AR.some(r => r.test(ar));
}
const SAY_CHECK = {
  ar: 'أنا مبشغّلش فحص المخزون من الشات، ومفيش فحص اشتغل. تقدر تشغّله بنفسك بالزرار اللي في شاشة الفحص اللي عايزه: ',
  en: 'I do not start stock checks from the chat, and no check was started. Start it yourself with the button on the screen of the check you want: ',
} as const;
/** The screens with the buttons, by the names the admin gives them. */
const CHECK_SCREENS = [
  ['/stores/[id]/stock/reorder', 'اقتراحات إعادة الطلب', 'Reorder Suggestions'],
  ['/stores/[id]/stock/deadstock', 'البضاعة الراكدة', 'Dead Stock'],
  ['/stores/[id]/stock/dashboard', 'نظرة عامة على المخزون', 'Inventory Overview'],
] as const;
const stockCheckNote = (capabilityId: string, locale: 'ar' | 'en'): Segment[] => [
  { kind: 'text', text: SAY_CHECK[locale] },
  ...CHECK_SCREENS.flatMap(([appPath, ar, en], i): Segment[] => [
    ...(i ? [{ kind: 'text' as const, text: locale === 'ar' ? '، ' : ', ' }] : []),
    { kind: 'cap', capabilityId, label: locale === 'ar' ? ar : en, appPath },
  ]),
];

/** `every`: all change tools; `isOn`: the ones this store's assistant may use. */
export function withOffChangeNote<R extends Reply>(
  r: R,
  text: string,
  locale: 'ar' | 'en',
  every: ToolSpec[],
  isOn: (name: string) => boolean,
  registry: RegistryView
): R {
  if (r.previews.length || !['answered', 'limited', 'not_covered'].includes(r.status)) return r;
  const check = every.find(t => t.name === STOCK_CHECK);
  // replaces the model's words: nothing it wrote may read as if a check is running
  if (check && !isOn(STOCK_CHECK) && asksForStockCheck(text))
    return { ...r, status: 'answered', segments: stockCheckNote(check.capabilityId, locale) };
  if (!asksForChange(text)) return r;
  // the choice the engine makes for a turn, over every change tool: the note is for a request whose best match is one that is off
  // (the stock check has its own rule above: "change the stock of the ring" is never answered with its screen)
  const changes = every.filter(t => t.policy !== 'free' && t.name !== STOCK_CHECK);
  const best = (tools: ToolSpec[]): ToolSpec | undefined =>
    selectTools(text, tools, registry, {
      mode: 'act',
      untrustedInContext: false,
      always: [],
      max: 1,
    })[0];
  // equal matches are ordered by name: with one side put first, that side wins every tie
  const off = best(changes.map(t => (isOn(t.name) ? t : { ...t, name: FIRST + t.name })));
  if (!off?.name.startsWith(FIRST)) return r;
  const on = best(changes.map(t => (isOn(t.name) ? { ...t, name: FIRST + t.name } : t)));
  const tie = !!on?.name.startsWith(FIRST);
  // "which product?": the assistant is on its way to a card with the one that is on
  const last = r.segments.at(-1);
  if (tie && r.status === 'answered' && last?.kind === 'text' && /[?؟]$/.test(last.text.trimEnd()))
    return r;
  const cap = registry.caps.get(off.capabilityId);
  if (!cap?.appPaths[0]) return r;
  const note: Segment[] = [
    { kind: 'text', text: (tie ? SAY_IF : SAY)[locale] },
    { kind: 'cap', capabilityId: cap.id, label: cap.title[locale], appPath: cap.appPaths[0] },
  ];
  // "not covered" is replaced: this IS the answer
  if (r.status === 'not_covered') return { ...r, status: 'answered', segments: note };
  // a blank line only between the model's words and the note: with no words there is nothing to separate
  const gap: Segment[] = r.segments.length ? [{ kind: 'text', text: '\n\n' }] : [];
  return { ...r, segments: [...r.segments, ...gap, ...note] };
}
