/**
 * The merchant asked for a change the assistant does not make (proven-changes.ts): the answer says so in fixed words and links the screen where they do it. Written by
 * the server, not left to the model: with the tool off the model has nothing to call and could only guess, or say the question is not covered.
 */
import {
  asksForChange,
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
  if (!asksForChange(text)) return r;
  // the choice the engine makes for a turn, over every change tool: the note is for a request whose best match is one that is off
  const changes = every.filter(t => t.policy !== 'free');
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
  return { ...r, segments: [...r.segments, { kind: 'text', text: '\n\n' }, ...note] };
}
