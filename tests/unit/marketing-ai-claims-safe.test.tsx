import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Home } from '../../apps/marketing/src/components/Home';
import { FeaturesPage } from '../../apps/marketing/src/components/FeaturesPage';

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
});
