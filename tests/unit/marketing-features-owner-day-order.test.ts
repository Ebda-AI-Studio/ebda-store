// FEATURES-ORDER-1221 (register row 3424): /features follows the owner's day. Products, orders, payment,
// delivery, customers, the AI details last, then pricing. The cash and InstaPay card is the first card in
// the payment section. The old order was store, ops (payments first), sell, ai, pricing: it fails this test.
import { describe, expect, it } from 'vitest';
import { THEMES } from '../../apps/marketing/src/lib/capability-registry';
import { CAPABILITIES, THEME_COPY } from '../../apps/marketing/src/lib/capabilities';

describe('/features theme order follows the owner day', () => {
  it('lists the themes in the owner-day order', () => {
    expect(THEMES.map(t => t.id)).toEqual([
      'store',
      'orders',
      'payment',
      'delivery',
      'sell',
      'ai',
      'pricing',
    ]);
  });

  it('puts the cash and InstaPay card first in the payment section', () => {
    const payment = THEMES.find(t => t.id === 'payment');
    expect(payment?.ids[0]).toBe('cashinstapay');
  });

  it('keeps AI after customers and pricing last', () => {
    const ids = THEMES.map(t => t.id);
    expect(ids.indexOf('ai')).toBeGreaterThan(ids.indexOf('sell'));
    expect(ids[ids.length - 1]).toBe('pricing');
  });

  for (const l of ['ar', 'en'] as const) {
    it(`${l}: every theme has a title and a lead, and the cash card names cash and InstaPay`, () => {
      for (const t of THEMES) {
        expect(THEME_COPY[l][t.id].title.length).toBeGreaterThan(0);
        expect(THEME_COPY[l][t.id].lead.length).toBeGreaterThan(0);
      }
      const card = CAPABILITIES[l].cashinstapay.t;
      expect(card).toMatch(l === 'ar' ? /كاش.*إنستاباي/ : /Cash.*InstaPay/);
    });
  }
});
