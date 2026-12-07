import type { CSSProperties } from 'react';
import type { Locale } from '../lib/site';

const AI_AT_WORK = {
  ar: {
    head: ['ابدأ ستور · الذكاء الاصطناعي', 'مثال توضيحي'],
    label: 'مثال لخطوات الذكاء الاصطناعي في المتجر، من الوصف لحد تأكيدك للطلب',
    steps: [
      'كتب وصف المنتج',
      'ترجمه للإنجليزي',
      'قرا إيصال إنستاباي اللي العميل رفعه',
      'نبهك لأي حاجة مش مطابقة',
      'الطلب جاهز لتأكيدك',
    ],
  },
  en: {
    head: ['Ebda Store · AI', 'Example'],
    label: 'An example of the AI steps inside the store, from the description to your confirmation',
    steps: [
      'Wrote the product description',
      'Translated it to English',
      'Read the InstaPay receipt the customer uploaded',
      'Flagged anything that did not match',
      'The order is ready for you to confirm',
    ],
  },
} as const;

/**
 * "Ebda AI at work", the signature element (Ruling MKT-DESIGN-V2): real HTML UI, not an image. Each step turns from silver
 * (working) to gold (done) as it scrolls in (CSS scroll timeline; the static finished state without it or under reduced motion).
 * Illustrative of the store's AI features (writing, translation, reading an InstaPay receipt), not a live feed: no timings, and the
 * last step is the merchant's own confirmation (the AI reads and flags, the owner approves).
 */
export function AiAtWork({ locale }: { locale: Locale }) {
  const c = AI_AT_WORK[locale];
  return (
    <div className="aiw" role="group" aria-label={c.label}>
      <div className="aiw-head" dir="ltr">
        <span>{c.head[0]}</span>
        <span>{c.head[1]}</span>
      </div>
      <ol className="aiw-steps">
        {c.steps.map((text, i) => (
          <li key={text} className="aiw-step" style={{ '--i': i } as CSSProperties}>
            <span className="aiw-dot" aria-hidden="true" />
            <span className="aiw-text">{text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
