import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Home } from '../../apps/marketing/src/components/Home';
import { FeaturesPage } from '../../apps/marketing/src/components/FeaturesPage';
import { ComparePage } from '../../apps/marketing/src/components/ComparePage';
import { COMPARE_SLUGS } from '../../apps/marketing/src/lib/site';
import { HELD_AI_CLAIMS } from '../../apps/marketing/src/lib/held-ai-claims';

const ROOT = path.resolve(__dirname, '../..');
/**
 * The AI claims the site may make (AI platform verification 2026-12-07, section 0): a merchant connects their OWN assistant with a key and READS
 * orders and products (Growth and Business); the AI reads an InstaPay receipt and the merchant confirms. Not claimed: writes by an assistant,
 * ordering by shoppers' assistants, a named assistant, Franco or "any spelling", "the AI watches mentions", a confirmation as a safety promise.
 */
const UNSAFE =
  /run your store|runs your store|يدير متجرك|everyday changes|التعديلات اليومية|favourite assistant|المفضل|place orders|order (?:through|by) (?:an )?(?:AI|assistant)|chatgpt|claude|gemini|openai|franco|فرانكو|عربيزي|any spelling|mention your store|بتذكر متجرك|requires? your (?:approval|confirmation)|approves? every/i;

describe('AI claims stay inside the verified list', () => {
  for (const l of ['ar', 'en'] as const) {
    it(`${l}: home and features carry no unverified AI claim`, () => {
      for (const html of [
        renderToStaticMarkup(<Home locale={l} />),
        renderToStaticMarkup(<FeaturesPage locale={l} />),
      ])
        expect(html).not.toMatch(UNSAFE);
    });
  }
  it('llms.txt and llms-full.txt carry no unverified AI claim', () => {
    for (const f of ['llms.txt', 'llms-full.txt'])
      expect(readFileSync(path.join(ROOT, 'apps/marketing/public', f), 'utf8'), f).not.toMatch(
        UNSAFE
      );
  });
  it('the home page does not claim the merchant assistant (read orders and products) until it is proven live', () => {
    const en = renderToStaticMarkup(<Home locale="en" />);
    expect(en).not.toContain('read your orders and products');
    expect(en).toContain('Google title');
  });
  it('the AI section headline is the one Ahmad chose (HOME-AI-HEADLINE-1), and the line under it only adds the review step', () => {
    const ar = renderToStaticMarkup(<Home locale="ar" />).match(
      /<section id="ainative".*?<\/section>/s
    )![0];
    const en = renderToStaticMarkup(<Home locale="en" />).match(
      /<section id="ainative".*?<\/section>/s
    )![0];
    expect(ar).toContain('بضغطة واحدة، عنوان منتجك في جوجل يتكتب بالعربي والإنجليزي.');
    expect(ar).toContain('بتقراه، وتعدّله لو محتاج، وبعدين تحفظه.');
    expect(en).toContain(
      'One click, and your product’s Google title is written in Arabic and English.'
    );
    expect(en).toContain('You read it, edit it if needed, then save it.');
    // the lead must not repeat the headline
    expect(ar.match(/بضغطة واحدة/g)).toHaveLength(1);
    expect(en.match(/One click/g)).toHaveLength(1);
  });
  for (const l of ['ar', 'en'] as const) {
    it(`${l}: no held AI claim (assistant, receipts, books, stock, numbers, the long writing list) on features, compare, pricing, llms`, () => {
      const pages = [
        renderToStaticMarkup(<FeaturesPage locale={l} />),
        renderToStaticMarkup(<Home locale={l} />),
        ...COMPARE_SLUGS.map(slug => renderToStaticMarkup(<ComparePage locale={l} slug={slug} />)),
        ...['llms.txt', 'llms-full.txt'].map(f =>
          readFileSync(path.join(ROOT, 'apps/marketing/public', f), 'utf8')
        ),
      ].join('\n');
      for (const c of HELD_AI_CLAIMS) {
        expect(c.proof.length, `${c.id} needs the proof that would put it back`).toBeGreaterThan(
          20
        );
        expect(pages, `${c.id} (${l})`).not.toContain(c[l].t);
      }
      expect(pages).not.toMatch(
        /receipt-to-expense|إيصالات المصروفات|reorder suggestions|اقتراحات إعادة الطلب|plain-language explanations|Descriptions, translation, SEO/
      );
    });
  }
});
