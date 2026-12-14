/**
 * How one value of a change card is written as text. Pure and without imports, because two places must agree on it: the card itself (components/assistant/CardRows)
 * and the test that proves every value a tool writes can be read on its card (apps/api/workers-do/assistant-card-shows-every-value.test.ts).
 * Nothing is cut. A value that carries both languages (`{ ar, en }`) is shown in the screen's language; a list is one item per line.
 */
type CardLang = 'ar' | 'en';
type Both = { ar: string; en: string };

/** The "which product" row. `mark` = what tells it apart when another product (or option) has the same name; the server fills it (smart-layer/target-identity.ts). */
export interface CardProduct {
  kind: 'product';
  id: string;
  name: string;
  nameAr?: string | null;
  mark?: Both | null;
  photo?: string | null;
  price?: string | null;
  variant?: { title: string; mark?: Both | null; price?: string | null } | null;
  variantCount?: number;
}
export const productText = (s: CardProduct, lang: CardLang): string =>
  [lang === 'ar' ? s.nameAr || s.name : s.name || s.nameAr || '', s.mark?.[lang]]
    .filter(Boolean)
    .join(' · ');
export const optionText = (s: CardProduct, lang: CardLang): string =>
  s.variant ? [s.variant.title, s.variant.mark?.[lang]].filter(Boolean).join(' · ') : '';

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
