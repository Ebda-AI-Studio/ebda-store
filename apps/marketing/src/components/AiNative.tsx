import { CAPABILITIES, THEMES } from '../lib/capabilities';
import type { Locale } from '../lib/site';
import { SiteLink } from './SiteLink';

/**
 * The AI section (Rulings AI-NATIVE-POSITIONING-1, HOME-MORE-TECH-1, AGENTS-SELLING-POINT-1): one night band showing the product WORKING as two small
 * consoles drawn in HTML, never a screenshot of a demo store. Left: the merchant types a product line and the AI writes and translates the
 * description (capability `ai`; the merchant reviews and publishes). Right: a merchant's own AI assistant, connected with a key (Merchant MCP, Growth
 * and Business only), answers harmless READ questions about today's orders and the week's best seller (read tools only). Examples only: the numbers are made up and say so.
 * Nothing here claims the assistant creates or designs a store, works on every plan, confirms payments, connects in one click or works with a named
 * assistant; nothing shows a confirmation step as a safety promise (AI audit 2026-12-07: the confirmation returns to the same assistant, so it
 * prevents accidents, not misuse), and nothing says shoppers' assistants can order. The other AI capabilities stay once each in the collapsed list
 * (tests/unit/marketing-capability-registry.test.tsx). Arabic uses Western digits.
 */
const COPY = {
  ar: {
    title: 'إنت بتبيع، والذكاء الاصطناعي بيكمّل الشغل.',
    lead: 'بيكتب لك الوصف ويترجمه، وتقدر توصّل مساعدك الذكي بمتجرك يقرا طلباتك ومنتجاتك ومبيعاتك ويعمل معاك التعديلات اليومية.',
    note: 'مثال',
    write: {
      label: 'مثال: الذكاء الاصطناعي بيكتب وصف المنتج ويترجمه',
      bar: 'ابدأ ستور · ذكاء اصطناعي',
      typed: 'إنت كتبت',
      input: 'خاتم دهب عيار 21، سوليتير',
      out: [
        ['الوصف', 'خاتم سوليتير من الدهب عيار 21، بتصميم هادي يلبس كل يوم ويتهادى في المناسبات.'],
        ['English', 'A solitaire ring in 21k gold, a quiet design for every day and for gifts.'],
      ],
      status: 'مسودة، وإنت اللي بتراجع وتنشر',
    },
    agent: {
      label: 'مثال: مساعد ذكي متوصّل بالمتجر بيجاوب على سؤال عن طلبات النهارده',
      bar: 'مساعدك الذكي · MCP',
      typed: 'إنت سألت',
      steps: [
        {
          ask: 'كام طلب جالنا النهارده؟',
          status: 'بيراجع طلبات النهارده',
          result: '3 طلبات جديدة، إجماليها 12,300 ج.م.',
        },
        {
          ask: 'إيه أكتر منتج اتباع الأسبوع ده؟',
          status: 'بيراجع مبيعات الأسبوع',
          result: 'إنسيال دهب رفيع، اتباع 6 مرات.',
        },
      ],
    },
    foot: 'متاح في باقتي النمو والأعمال، ومحتاج مساعد بيدعم MCP ومفتاح من متجرك.',
    link: 'اعرف أكتر',
    more: 'باقي إمكانيات الذكاء الاصطناعي',
  },
  en: {
    title: 'You sell. The AI keeps the work moving.',
    lead: 'It writes and translates your descriptions, and you can connect your own AI assistant to read your orders, products and sales and make everyday changes.',
    note: 'Example',
    write: {
      label: 'Example: the AI writes a product description and translates it',
      bar: 'Ebda Store · AI',
      typed: 'You typed',
      input: '21k gold ring, solitaire',
      out: [
        [
          'Description',
          'A solitaire ring in 21k gold, a quiet design for every day and for gifts.',
        ],
        ['العربية', 'خاتم سوليتير من الدهب عيار 21، بتصميم هادي يلبس كل يوم ويتهادى في المناسبات.'],
      ],
      status: 'A draft: you review and publish',
    },
    agent: {
      label: "Example: a connected AI assistant answers a question about today's orders",
      bar: 'Your AI assistant · MCP',
      typed: 'You asked',
      steps: [
        {
          ask: 'How many orders came in today?',
          status: "Checking today's orders",
          result: '3 new orders, EGP 12,300 in total.',
        },
        {
          ask: 'What sold best this week?',
          status: "Checking this week's sales",
          result: 'Slim gold chain, sold 6 times.',
        },
      ],
    },
    foot: 'On the Growth and Business plans, with an assistant that supports MCP and a key from your store.',
    link: 'Learn more',
    more: 'More AI features',
  },
} as const;

export function AiNative({ locale, helpUrl }: { locale: Locale; helpUrl: string }) {
  const theme = THEMES.find(t => t.id === 'ai')!;
  const c = COPY[locale];
  // the capability shown as a console (`ai`: writing and translating); the rest stay once each in the collapsed list
  const shown = new Set<string>(['ai']);
  return (
    <section id="ainative" className="section band-dark ainative" aria-labelledby="ainative-h">
      <div className="wrap">
        <h2 id="ainative-h" data-rv>
          {c.title}
        </h2>
        <p className="lead">{c.lead}</p>
        <div className="ai-consoles">
          <figure className="ai-console" data-ai-area="ai" role="img" aria-label={c.write.label}>
            <figcaption className="ai-bar">
              <span>{c.write.bar}</span>
              <span className="ai-ex">{c.note}</span>
            </figcaption>
            <div className="ai-row" aria-hidden="true">
              <img
                src="/looks/img/da__ring.webp"
                width={96}
                height={96}
                alt=""
                loading="lazy"
                decoding="async"
              />
              <p>
                <small>{c.write.typed}</small>
                {c.write.input}
              </p>
            </div>
            <ol className="ai-out" aria-hidden="true">
              {c.write.out.map(([k, v], i) => (
                <li key={k} style={{ '--i': i } as React.CSSProperties}>
                  <small>{k}</small>
                  <p dir={/^[A-Za-z]/.test(v) ? 'ltr' : 'rtl'}>{v}</p>
                </li>
              ))}
            </ol>
            <p className="ai-status" aria-hidden="true">
              {c.write.status}
            </p>
          </figure>
          <figure className="ai-console" data-ai-area="agent" role="img" aria-label={c.agent.label}>
            <figcaption className="ai-bar">
              <span>{c.agent.bar}</span>
              <span className="ai-ex">{c.note}</span>
            </figcaption>
            {c.agent.steps.map((st, n) => (
              <div className="ai-step" key={st.ask} aria-hidden="true">
                <p className="ai-ask">
                  <small>{c.agent.typed}</small>
                  {st.ask}
                </p>
                <ol className="ai-out">
                  <li style={{ '--i': n * 2 } as React.CSSProperties}>
                    <span className="ai-pill">{st.status}</span>
                  </li>
                  <li style={{ '--i': n * 2 + 1 } as React.CSSProperties}>
                    <p>{st.result}</p>
                  </li>
                </ol>
              </div>
            ))}
          </figure>
        </div>
        <p className="ai-foot">
          {c.foot}{' '}
          <SiteLink href={helpUrl} locale={locale}>
            {c.link}
          </SiteLink>
        </p>
        <details className="ai-more">
          <summary>{c.more}</summary>
          <ul className="ai-flow" role="list">
            {theme.ids
              .filter(id => !shown.has(id))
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
