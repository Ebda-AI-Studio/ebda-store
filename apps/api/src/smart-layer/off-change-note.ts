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
  const [best] = selectTools(
    text,
    every.filter(t => t.policy !== 'free'),
    registry,
    { mode: 'act', untrustedInContext: false, always: [], max: 1 }
  );
  const cap = best && !isOn(best.name) ? registry.caps.get(best.capabilityId) : undefined;
  if (!cap?.appPaths[0]) return r;
  const note: Segment[] = [
    { kind: 'text', text: SAY[locale] },
    { kind: 'cap', capabilityId: cap.id, label: cap.title[locale], appPath: cap.appPaths[0] },
  ];
  // "not covered" is replaced: this IS the answer
  if (r.status === 'not_covered') return { ...r, status: 'answered', segments: note };
  return { ...r, segments: [...r.segments, { kind: 'text', text: '\n\n' }, ...note] };
}
