import type { CSSProperties } from 'react';
import type { Locale } from '../lib/site';

const AI_AT_WORK = {
  ar: {
    head: ['ابدأ ستور · الذكاء الاصطناعي', 'شغّال'],
    label: 'خطوات الذكاء الاصطناعي في المتجر، من الوصف لحد تأكيد الطلب',
    steps: [
      ['كتبنا وصف المنتج', '00:02'],
      ['ترجمناه للإنجليزي', '00:05'],
      ['أكدنا تحويل إنستاباي من الصورة', '00:09'],
      ['الطلب اتأكد', '00:10'],
    ],
  },
  en: {
    head: ['Ebda Store · AI', 'working'],
    label: 'The AI steps inside the store, from the description to the confirmed order',
    steps: [
      ['Wrote the product description', '00:02'],
      ['Translated it to English', '00:05'],
      ['Confirmed the InstaPay transfer from the screenshot', '00:09'],
      ['Order confirmed', '00:10'],
    ],
  },
} as const;

/**
 * "Ebda AI at work", the signature element (Ruling MKT-DESIGN-V2): real HTML UI, not an image. Each step turns from silver
 * (working) to gold (done) as it scrolls in (CSS scroll timeline; the static finished state without it or under reduced motion).
 * Illustrative of the store's AI features (writing, translation, InstaPay confirmation), not a live feed.
 */
// pq-allow(unused-export): consumed by the home and /store in the stacked MKT-1130 PRs
export function AiAtWork({ locale }: { locale: Locale }) {
  const c = AI_AT_WORK[locale];
  return (
    <div className="aiw" role="group" aria-label={c.label}>
      <div className="aiw-head" dir="ltr">
        <span>{c.head[0]}</span>
        <span>{c.head[1]}</span>
      </div>
      <ol className="aiw-steps">
        {c.steps.map(([text, t], i) => (
          <li key={text} className="aiw-step" style={{ '--i': i } as CSSProperties}>
            <span className="aiw-dot" aria-hidden="true" />
            <span className="aiw-text">{text}</span>
            <span className="aiw-t" dir="ltr">
              {t}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
