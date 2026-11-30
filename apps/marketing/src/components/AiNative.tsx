import { CAPABILITIES, THEMES } from '../lib/capabilities';
import type { Locale } from '../lib/site';
import { AiAtWork } from './AiAtWork';

/** The three capabilities the timeline above already shows; they stay listed with the rest so every capability appears once. */
const COPY = {
  ar: {
    title: 'إنت بتبيع، وابدأ ستور بيخلّص الباقي.',
    lead: 'الذكاء الاصطناعي بيجهّز الشغل، وإنت اللي بتراجع وتنشر.',
    more: 'كل إمكانيات الذكاء الاصطناعي',
  },
  en: {
    title: 'You sell. Ebda Store does the rest.',
    lead: 'The AI prepares the work. You review and publish.',
    more: 'Every AI feature',
  },
} as const;

/**
 * The AI section: a flat night band with the "Ebda AI at work" timeline (real HTML UI, Ruling MKT-DESIGN-V2), and every
 * capability tagged `ai` in a collapsed list, so each capability still appears once
 * (tests/unit/marketing-capability-registry.test.tsx).
 */
export function AiNative({ locale }: { locale: Locale }) {
  const theme = THEMES.find(t => t.id === 'ai')!;
  const c = COPY[locale];
  return (
    <section id="ainative" className="section band-dark ainative" aria-labelledby="ainative-h">
      <div className="wrap">
        <div className="ainative-grid">
          <div className="ainative-copy">
            <h2 id="ainative-h" data-rv>
              {c.title}
            </h2>
            <p className="lead">{c.lead}</p>
          </div>
          <AiAtWork locale={locale} />
        </div>
        <details className="ai-more">
          <summary>{c.more}</summary>
          <ul className="ai-flow" role="list">
            {theme.ids.map(id => (
              <li key={id} data-ai-area={id}>
                <h3>{CAPABILITIES[locale][id].t}</h3>
                <p>{CAPABILITIES[locale][id].d}</p>
              </li>
            ))}
          </ul>
        </details>
      </div>
    </section>
  );
}
