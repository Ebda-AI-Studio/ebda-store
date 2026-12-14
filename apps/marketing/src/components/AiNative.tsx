import type { Locale } from '../lib/site';
import { AiProductScreen } from './AiProductScreen';

/**
 * The AI section (Rulings AI-NATIVE-POSITIONING-1, HOME-MORE-TECH-1; claims trimmed to what is proven live, 2026-12-07): one night band with ONE
 * view of the product's own screen (AiProductScreen, labelled as an illustrative example) and two plain sentences. What is proven live: the AI
 * writes the Google title in Arabic and English, the merchant reviews before saving, and a shopper's AI assistant can search a store's products.
 * Nothing here claims the AI fills the description or the English name, answers for search engines, reads receipts, protects typed text, works for
 * the merchant's own assistant, or delivers anywhere. The bigger capability list lives on /features, not here.
 */
const COPY = {
  ar: {
    title: 'بضغطة واحدة، عنوان منتجك في جوجل يتكتب بالعربي والإنجليزي.',
    lead: 'بتقراه، وتعدّله لو محتاج، وبعدين تحفظه.',
    foot: 'ومساعد الذكاء الاصطناعي اللي مع عميلك يقدر يبحث في منتجاتك بالعربي أو الإنجليزي، حتى لو وصف اللي عايزه بالمعنى.',
  },
  en: {
    title: 'One click, and your product’s Google title is written in Arabic and English.',
    lead: 'You read it, edit it if needed, then save it.',
    foot: 'And the AI assistant a shopper uses can search your products in Arabic or English, even when they describe what they want by meaning.',
  },
} as const;

export function AiNative({ locale }: { locale: Locale }) {
  const c = COPY[locale];
  return (
    <section id="ainative" className="section band-dark ainative" aria-labelledby="ainative-h">
      <div className="wrap">
        <div className="ai-grid">
          <div className="ai-text">
            <h2 id="ainative-h" data-rv>
              {c.title}
            </h2>
            <p className="lead">{c.lead}</p>
            <p className="ai-foot">{c.foot}</p>
          </div>
          <AiProductScreen locale={locale} />
        </div>
      </div>
    </section>
  );
}
