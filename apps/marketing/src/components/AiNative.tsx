import { CAPABILITIES, THEMES } from '../lib/capabilities';
import type { Locale } from '../lib/site';

/**
 * The AI section (approved audit S4): three visual tiles, each a real before and after drawn in HTML (not a screenshot of a demo store), then the
 * other five AI capabilities in a collapsed list, so every capability tagged `ai` still appears once
 * (tests/unit/marketing-capability-registry.test.tsx). The examples are illustrative; each says only what the capability's own copy says.
 * Arabic uses Western digits (digits-1-western-only).
 */
type Tile = {
  id: 'ai' | 'search' | 'assistant';
  title: string;
  before: { label: string; lines: readonly string[] };
  after: { label: string; lines: readonly string[] };
};

const COPY = {
  ar: {
    title: 'إنت بتبيع، وابدأ ستور بيخلّص الباقي.',
    lead: 'الذكاء الاصطناعي بيجهّز الشغل، وإنت اللي بتراجع وتنشر.',
    more: 'باقي إمكانيات الذكاء الاصطناعي',
    note: 'أمثلة توضيحية.',
    tiles: [
      {
        id: 'ai',
        title: 'بيكتب',
        before: { label: 'قبل', lines: ['خاتم دهب عيار 21، سوليتير'] },
        after: {
          label: 'بعد',
          lines: [
            'خاتم سوليتير من الدهب عيار 21، بتصميم هادي يلبس كل يوم ويتهادى في المناسبات.',
            'A solitaire ring in 21k gold, a quiet design for every day and for gifts.',
          ],
        },
      },
      {
        id: 'search',
        title: 'بيدوّر',
        before: { label: 'عميلك كتب', lines: ['gazma'] },
        after: { label: 'البحث لقى', lines: ['جزمة جلد رجالي', 'حذاء كاجوال', 'جزمة رياضية'] },
      },
      {
        id: 'assistant',
        title: 'بيرد',
        before: { label: 'إنت سألت', lines: ['فيه كام طلب جديد النهارده؟'] },
        after: { label: 'المساعد رد', lines: ['3 طلبات جديدة، وواحد منهم محتاج تأكيد دفع.'] },
      },
    ],
  },
  en: {
    title: 'You sell. Ebda Store does the rest.',
    lead: 'The AI prepares the work. You review and publish.',
    more: 'More AI features',
    note: 'Illustrative examples.',
    tiles: [
      {
        id: 'ai',
        title: 'Writes',
        before: { label: 'Before', lines: ['21k gold ring, solitaire'] },
        after: {
          label: 'After',
          lines: [
            'A solitaire ring in 21k gold, a quiet design for every day and for gifts.',
            'خاتم سوليتير من الدهب عيار 21، بتصميم هادي يلبس كل يوم ويتهادى في المناسبات.',
          ],
        },
      },
      {
        id: 'search',
        title: 'Searches',
        before: { label: 'Your shopper typed', lines: ['gazma'] },
        after: {
          label: 'Search found',
          lines: ['Men’s leather shoes', 'Casual shoes', 'Sports shoes'],
        },
      },
      {
        id: 'assistant',
        title: 'Answers',
        before: { label: 'You asked', lines: ['How many new orders today?'] },
        after: {
          label: 'The assistant replied',
          lines: ['3 new orders, and one needs a payment check.'],
        },
      },
    ],
  },
} as const;

export function AiNative({ locale }: { locale: Locale }) {
  const theme = THEMES.find(t => t.id === 'ai')!;
  const c = COPY[locale];
  const tiled = new Set<string>(c.tiles.map(t => t.id));
  return (
    <section id="ainative" className="section band-dark ainative" aria-labelledby="ainative-h">
      <div className="wrap">
        <h2 id="ainative-h" data-rv>
          {c.title}
        </h2>
        <p className="lead">{c.lead}</p>
        <ul className="ai-tiles">
          {(c.tiles as readonly Tile[]).map((t, i) => (
            <li key={t.id} data-ai-area={t.id} data-rv style={{ '--i': i } as React.CSSProperties}>
              <h3>{t.title}</h3>
              <div className="ai-ba">
                <div className="ai-before">
                  <span className="ai-tag">{t.before.label}</span>
                  {t.before.lines.map(l => (
                    <p key={l}>{l}</p>
                  ))}
                </div>
                <div className="ai-after">
                  <span className="ai-tag">{t.after.label}</span>
                  {t.after.lines.map(l => (
                    <p key={l}>{l}</p>
                  ))}
                </div>
              </div>
            </li>
          ))}
        </ul>
        <p className="muted small ai-note">{c.note}</p>
        <details className="ai-more">
          <summary>{c.more}</summary>
          <ul className="ai-flow" role="list">
            {theme.ids
              .filter(id => !tiled.has(id))
              .map(id => (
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
