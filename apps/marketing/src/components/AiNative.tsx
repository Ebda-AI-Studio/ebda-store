import { CAPABILITIES, THEMES } from '../lib/capabilities';
import type { Locale } from '../lib/site';
import { AiProductScreen } from './AiProductScreen';
import { SiteLink } from './SiteLink';

/**
 * The AI section (Rulings AI-NATIVE-POSITIONING-1, HOME-MORE-TECH-1, AGENTS-SELLING-POINT-1; the "feels AI-made" pass, Ahmad 2026-12-07): one night
 * band with ONE large view of the product's own screen where the AI fills a product (AiProductScreen, rebuilt from the admin's own messages and
 * layout, values from the live demo store), and for the merchant's own assistant one plain sentence with a link, not a second console. The copy says
 * what only this product does: it fills only the EMPTY fields (NEVER-OVERWRITE-1), in Arabic and English. Nothing here claims the assistant creates
 * or designs a store, writes, works on every plan, confirms payments, connects in one click or works with a named assistant, and no confirmation step
 * is shown as a safety promise. The other AI capabilities stay once each in the collapsed list (tests/unit/marketing-capability-registry.test.tsx).
 */
const COPY = {
  ar: {
    title: 'اكتب اسم المنتج، والباقي يتملا.',
    lead: 'الذكاء الاصطناعي بيملا الخانات الفاضية بس، بالعربي والإنجليزي. أي حاجة كتبتها بنفسك بتفضل زي ما هي، وإنت اللي بتراجع قبل ما تحفظ.',
    foot: 'ولو عندك مساعد ذكاء اصطناعي بيدعم MCP، تقدر توصّله بمتجرك بمفتاح يقرا طلباتك ومنتجاتك. في باقتي النمو والأعمال.',
    link: 'اعرف أكتر',
    more: 'باقي إمكانيات الذكاء الاصطناعي',
  },
  en: {
    title: 'Type the product name. The rest fills in.',
    lead: 'The AI fills only the empty fields, in Arabic and English. Anything you typed stays as you wrote it, and you review before you save.',
    foot: 'If you use an AI assistant that supports MCP, you can connect it to your store with a key to read your orders and products. On the Growth and Business plans.',
    link: 'Learn more',
    more: 'More AI features',
  },
} as const;

export function AiNative({ locale, helpUrl }: { locale: Locale; helpUrl: string }) {
  const theme = THEMES.find(t => t.id === 'ai')!;
  const c = COPY[locale];
  // the screen above is the product's own, not a capability card: every AI capability stays once in the collapsed list
  const shown = new Set<string>();
  return (
    <section id="ainative" className="section band-dark ainative" aria-labelledby="ainative-h">
      <div className="wrap">
        <div className="ai-grid">
          <div className="ai-text">
            <h2 id="ainative-h" data-rv>
              {c.title}
            </h2>
            <p className="lead">{c.lead}</p>
            <p className="ai-foot">
              {c.foot}{' '}
              <SiteLink href={helpUrl} locale={locale}>
                {c.link}
              </SiteLink>
            </p>
          </div>
          <AiProductScreen locale={locale} />
        </div>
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
