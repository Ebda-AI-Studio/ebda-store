/**
 * How one value of a change card is written as text. Pure and without imports, because two places must agree on it: the card itself (components/assistant/CardRows)
 * and the test that proves every value a tool writes can be read on its card (apps/api/workers-do/assistant-card-shows-every-value.test.ts).
 * Nothing is cut. A value that carries both languages (`{ ar, en }`) is shown in the screen's language; a list is one item per line.
 */
export type CardLang = 'ar' | 'en';

export function cardValueText(v: unknown, lang: CardLang = 'en'): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.length ? v.map(x => cardValueText(x, lang)).join('\n') : '—';
  const o = v as Record<string, unknown>;
  if (
    Object.keys(o).sort().join() === 'ar,en' &&
    typeof o.ar === 'string' &&
    typeof o.en === 'string'
  )
    return lang === 'ar' ? o.ar : o.en;
  return Object.entries(o)
    .filter(([, x]) => x !== null && x !== undefined && x !== '')
    .map(([k, x]) => `${k}: ${cardValueText(x, lang)}`)
    .join(' · ');
}
