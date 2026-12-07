/**
 * The studio home is Store-first and honest (Ahmad 2026-12-07; OFFICE-AND-FREE-SETUP-1): one message and one action for a shop owner, early
 * proof from the real product parts, the price and trial from the one source, free help to start, Ebda Chat second, and no claim the code
 * does not back (the InstaPay receipt is READ by the AI and CONFIRMED by the merchant; subscription auto-confirm is a different feature).
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { StudioHomePage } from '../../apps/marketing/src/components/StudioHome';
import { PLANS } from '../../apps/marketing/src/lib/plans';
import { EXAMPLE_ORDER } from '../../apps/marketing/src/lib/example-order';
import { STUDIO_HOME } from '../../apps/marketing/src/lib/studio-home';
import { FACTS } from '../../packages/shared/src/foundation/facts';
import { BRAND, officeInfo } from '../../packages/shared/src/brand';

const section = (html: string, id: string) => {
  const from = html.indexOf(`id="${id}"`);
  const next = html.indexOf('<section', from + 1);
  return html.slice(from, next === -1 ? undefined : next);
};
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('studio home: Store first', () => {
  for (const l of ['ar', 'en'] as const) {
    const html = renderToStaticMarkup(<StudioHomePage locale={l} />);
    const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
    it(`${l}: one primary action, Store first, Ebda Chat only after the price and the help`, () => {
      const signup = main.indexOf('href="https://store.ebda.app/signup"');
      expect(signup).toBeGreaterThan(-1);
      // the hero holds the Store's action before anything about Ebda Chat
      expect(signup).toBeLessThan(main.indexOf(l === 'ar' ? 'ابدأ شات' : 'Ebda Chat'));
      const ids = ['how', 'plans', 'ai', 'help', 'chat', 'trust'].map(i =>
        main.indexOf(`id="${i}"`)
      );
      expect(ids.every(i => i > -1)).toBe(true);
      expect([...ids].sort((a, b) => a - b)).toEqual(ids);
      // the Chat section offers its page, never a sign-up (Chat is the second product)
      expect(section(main, 'chat')).not.toContain('store.ebda.app/signup');
      expect(section(main, 'chat')).not.toContain(BRAND.domains.whatsappApp);
    });
    it(`${l}: trial days come from the facts module and the price from the plan catalogue`, () => {
      const hero = main.slice(0, main.indexOf('id="how"'));
      expect(hero).toContain(`>${FACTS.trial.days}<`);
      const lowest = Math.min(...PLANS.flatMap(p => (p.price ? [p.price.amountMinor / 100] : [])));
      expect(hero).toContain(lowest.toLocaleString('en-US'));
      const plans = section(main, 'plans');
      for (const p of PLANS)
        expect(plans).toContain((p.price!.amountMinor / 100).toLocaleString('en-US'));
      expect(plans).toMatch(/\/store\/?#pricing/);
      // a plan link must not use an id that hash-forward.js forwards to /store
      expect(main).not.toMatch(/href="#(story|looks|pricing|faq|start)"/);
    });
    it(`${l}: the example is built from product parts, labelled as an example, no demo-store screenshot, no invented timings`, () => {
      const how = section(main, 'how');
      expect(how).toContain('class="jr jr-plain"');
      expect((how.match(/class="rc"/g) ?? []).length).toBe(2);
      expect(text(how)).toMatch(l === 'ar' ? /مثال/ : /example/i);
      expect(how).not.toMatch(/<img/);
      expect(main).not.toMatch(/\/devices\/|\/looks\//);
      expect(main).not.toMatch(/\b0\d:\d\d\b/);
    });
    it(`${l}: the hero SHOWS a store (HTML, labelled example) and one order runs through every visual`, () => {
      const hero = main.slice(0, main.indexOf('id="how"'));
      expect(hero).toContain('class="sv"');
      expect(hero).toContain(EXAMPLE_ORDER.money(l));
      expect(hero).toContain(STUDIO_HOME[l].how.storefront.order);
      expect(hero).toContain(STUDIO_HOME[l].how.storefront.caption);
      expect(hero).not.toMatch(/<img/);
      // the same amount and order number on the customer's screen and the merchant's receipt
      const how = section(main, 'how');
      expect(how.split(EXAMPLE_ORDER.money(l)).length - 1).toBe(2);
      expect((how.match(/#1042/g) ?? []).length).toBe(2);
      // one order, paid one way: no cash-on-delivery message, no "reply yes" line
      expect(text(how)).not.toMatch(/نعم|reply yes|cash-on-delivery order/i);
      expect(how).not.toContain('wa-bubble');
    });
    it(`${l}: InstaPay is read by the AI and confirmed by the merchant, never "confirmed" by the AI`, () => {
      const t = text(main);
      expect(t).not.toMatch(
        /أكدنا تحويل|اتأكدنا من تحويل|بيأكد تحويلات|confirms? InstaPay|Confirmed the InstaPay|We checked the InstaPay/i
      );
      expect(t).toContain(l === 'ar' ? 'إنت اللي بتأكد' : 'you do the confirming');
    });
    it(`${l}: help to set up and move products is free, claims only the real import formats and promises no time`, () => {
      const help = text(section(main, 'help'));
      expect(help).toMatch(l === 'ar' ? /ببلاش/ : /free/);
      expect(help).toMatch(/Shopify/);
      expect(help).toMatch(/Excel/);
      expect(help).toMatch(/CSV/);
      // no other platform is named as an import source, no turnaround is promised
      expect(help).not.toMatch(/woocommerce|salla|zid|wuilt|youcan|expandcart|easyorders|wix/i);
      expect(help).not.toMatch(/\d+\s*(ساعة|ساعات|يوم|أيام|hours?|days?|minutes?|دقيقة|دقايق)/);
      // the free line is also one tap from the primary action, in the hero
      expect(main.slice(0, main.indexOf('id="how"'))).toContain('href="#help"');
      // the contact path uses an existing topic
      expect(help).not.toBe('');
      expect(section(main, 'help')).toContain('topic=store-support');
    });
    it(`${l}: Ebda CRM and Ebda ERP are one quiet line, services are one plain link to the company site`, () => {
      expect((main.match(/data-coming-soon="row"/g) ?? []).length).toBe(1);
      expect(main).toContain('data-coming-soon="crm"');
      expect(main).toContain('data-coming-soon="erp"');
      expect(main).not.toContain('data-service="');
      expect((main.match(/href="https:\/\/ebdaaistudio\.com/g) ?? []).length).toBe(1);
    });
    it(`${l}: no technology provider is named`, () => {
      expect(text(main)).not.toMatch(
        /cloudflare|gemini|workers ai|openai|anthropic|claude|llama|neon|railway/i
      );
    });
  }
});

describe('the office: visits need an appointment booked in advance (OFFICE-AND-FREE-SETUP-1)', () => {
  it('both languages say so, from the one BRAND source, and imply no walk-in', () => {
    expect(officeInfo('en').meeting).toMatch(/by appointment only, booked in advance/);
    expect(officeInfo('ar').meeting).toMatch(/بميعاد سابق/);
    expect(officeInfo('ar').meeting).toMatch(/قبل ما تيجي/);
    expect(officeInfo('en').meeting + officeInfo('ar').meeting).not.toMatch(
      /walk-in|opening hours/i
    );
  });
});
