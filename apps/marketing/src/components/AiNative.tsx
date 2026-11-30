import { CAPABILITIES, THEMES, THEME_COPY } from '../lib/capabilities';
import type { Locale } from '../lib/site';

/** Three AI tiles carry a small drawn UI (illustrative, not interactive: one labelled image each); the rest stay in a list. */
const TILES = ['ai', 'search', 'assistant'] as const;
const DEMO = {
  ar: {
    label: 'مثال توضيحي',
    more: 'باقي إمكانيات الذكاء الاصطناعي',
    ai: { from: 'جزمة جلد', lines: ['وصف بالعربي', 'Description in English'] },
    search: { query: 'gazma', hits: ['جزمة جلد أسود', 'جزمة رياضية'] },
    assistant: { ask: 'ضيف منتج جديد بسعر 450', reply: 'اتضاف كمسودة، راجعه وانشره.' },
  },
  en: {
    label: 'Illustration',
    more: 'More AI features',
    ai: { from: 'Leather shoe', lines: ['Description in Arabic', 'Description in English'] },
    search: { query: 'gazma', hits: ['Black leather shoe', 'Sport shoe'] },
    assistant: { ask: 'Add a new product at 450', reply: 'Added as a draft. Review and publish.' },
  },
} as const;

/**
 * The AI theme: three visual tiles (write, search, assistant), then the other capabilities tagged `ai` in a collapsed list,
 * so every capability still appears once (tests/unit/marketing-capability-registry.test.tsx).
 */
export function AiNative({ locale }: { locale: Locale }) {
  const theme = THEMES.find(t => t.id === 'ai')!;
  const d = DEMO[locale];
  const rest = theme.ids.filter(id => !(TILES as readonly string[]).includes(id));
  return (
    <>
      <p className="lead">{THEME_COPY[locale].ai.lead}</p>
      <ul className="ai-tiles" role="list">
        {TILES.map((id, i) => (
          <li
            key={id}
            className="ai-tile"
            data-ai-area={id}
            data-rv
            style={{ '--i': i } as React.CSSProperties}
          >
            <div
              className="ai-demo"
              role="img"
              aria-label={`${d.label}: ${CAPABILITIES[locale][id].t}`}
            >
              {id === 'ai' && (
                <>
                  <span className="ai-chip">{d.ai.from}</span>
                  <span className="ai-arrow" aria-hidden="true" />
                  <span className="ai-line">{d.ai.lines[0]}</span>
                  <span className="ai-line">{d.ai.lines[1]}</span>
                </>
              )}
              {id === 'search' && (
                <>
                  <span className="ai-input" dir="ltr">
                    {d.search.query}
                  </span>
                  {d.search.hits.map(h => (
                    <span key={h} className="ai-hit">
                      {h}
                    </span>
                  ))}
                </>
              )}
              {id === 'assistant' && (
                <>
                  <span className="ai-bubble ai-bubble-me">{d.assistant.ask}</span>
                  <span className="ai-bubble">{d.assistant.reply}</span>
                </>
              )}
            </div>
            <h3>{CAPABILITIES[locale][id].t}</h3>
            <p>{CAPABILITIES[locale][id].d}</p>
          </li>
        ))}
      </ul>
      <details className="ai-more">
        <summary>{d.more}</summary>
        <ul className="ai-flow" role="list">
          {rest.map(id => (
            <li key={id} data-ai-area={id}>
              <h3>{CAPABILITIES[locale][id].t}</h3>
              <p>{CAPABILITIES[locale][id].d}</p>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}
