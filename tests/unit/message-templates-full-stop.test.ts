/**
 * `renderSmsTemplate` drops the sentence that names a missing tracking number or reason, back to the full stop before it.
 * A template with no full stop before `{tracking}` or `{reason}` would lose nearly its whole text, so every template that
 * uses one of them must still name the order when the fact is missing.
 */
import { describe, expect, it } from 'vitest';
import {
  PUSH_TEMPLATES,
  SMS_TEMPLATES,
  renderSmsTemplate,
} from '../../packages/shared/src/notifications';

const FACTS = ['{tracking}', '{reason}'] as const;

const templates = (['en', 'ar'] as const).flatMap(locale => [
  ...Object.entries(SMS_TEMPLATES).map(([event, t]) => ({
    name: `sms ${event} ${locale}`,
    locale,
    template: t[locale],
  })),
  ...Object.entries(PUSH_TEMPLATES).map(([event, t]) => ({
    name: `push ${event} ${locale}`,
    locale,
    template: t.body[locale],
  })),
]);
const withFact = templates.filter(t => FACTS.some(fact => t.template.includes(fact)));

const namesTheOrder = (template: string, locale: 'en' | 'ar') =>
  renderSmsTemplate(
    template,
    { customerName: 'Mona', orderNumber: 'ORD-1', storeId: 's1', storeName: 'Demo' },
    locale
  ).includes('ORD-1');

describe('a template that names a tracking number or a reason', () => {
  it('is found by this guard, for both facts', () => {
    for (const fact of FACTS) expect(withFact.some(t => t.template.includes(fact))).toBe(true);
  });

  it.each(withFact)('$name still names the order without the fact', ({ template, locale }) => {
    expect(namesTheOrder(template, locale)).toBe(true);
  });

  it('is caught when it has no full stop before the fact', () => {
    expect(namesTheOrder('Hi {name}, order #{number} has shipped, track: {tracking}', 'en')).toBe(
      false
    );
  });
});
