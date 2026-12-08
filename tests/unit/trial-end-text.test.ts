import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TRIAL_LENGTH_DAYS,
  UNPAID_PAUSE_DAYS,
  trialEndText,
  unpaidRenewalText,
} from '../../packages/shared/src/trial-end';
import {
  addDays,
  INSTAPAY_GRACE_DAYS,
  TRIAL_DAYS,
} from '../../apps/api/src/services/billing/period';
import { lifecycleContent } from '../../apps/api/src/services/email-templates/lifecycle';

/** One true story about the end of the trial: the text's days are the billing code's days. */
const ROOT = join(__dirname, '..', '..');
const messages = (l: 'ar' | 'en') =>
  JSON.parse(readFileSync(join(ROOT, `apps/admin/src/i18n/messages/${l}.json`), 'utf8'));
const FREE_PLAN = /free plan|returns to free|moves to free|الباقة المجانية|للمجانية/i;
const end = new Date('2026-12-22T10:00:00.000Z');
const email = (method: 'instapay' | 'card' | 'none', lang: 'ar' | 'en') =>
  lifecycleContent(
    {
      kind: 'trial_recap',
      storeName: 'Demo',
      links: { products: '', payment: '', storefront: '', billing: 'https://admin.test/billing' },
      unsubscribeUrl: 'https://admin.test/unsubscribe',
      daysLeft: 4,
      trialEnd: { method, trialEndsAt: end },
    },
    lang
  );

describe('end of the trial', () => {
  it('uses the day counts of the billing code', () => {
    expect(TRIAL_LENGTH_DAYS).toBe(TRIAL_DAYS);
    expect(UNPAID_PAUSE_DAYS).toBe(INSTAPAY_GRACE_DAYS);
    for (const lang of ['ar', 'en'] as const) {
      const { signup, flow } = messages(lang).onboarding;
      expect(signup.subtitle).toContain(String(TRIAL_DAYS));
      expect(flow.plan.subtitle).toContain(String(TRIAL_DAYS));
      expect(flow.plan.trialNote).toContain('{days}');
    }
  });

  it('InstaPay: names the trial end and the day the billing job may pause the store', () => {
    expect(addDays(end, INSTAPAY_GRACE_DAYS).toISOString()).toBe('2026-12-25T10:00:00.000Z');
    const en = trialEndText({ method: 'instapay', trialEndsAt: end }, 'en');
    expect(en).toContain('22 December 2026');
    expect(en).toContain('not confirmed by 25 December 2026, your store is paused');
    const ar = trialEndText({ method: 'instapay', trialEndsAt: end }, 'ar');
    expect(ar).toContain('22 ديسمبر 2026');
    expect(ar).toContain('25 ديسمبر 2026');
    expect(ar).toContain('هيقف مؤقتًا');
    expect(unpaidRenewalText(end, 'en')).toContain('25 December 2026');
  });

  it('card and no method: no pause date is promised, new orders stop', () => {
    for (const method of ['card', 'none'] as const) {
      const en = trialEndText({ method, trialEndsAt: end }, 'en');
      expect(en).toMatch(/new orders/);
      expect(en).not.toContain('25 December');
    }
  });

  it('dates are Cairo dates', () => {
    const late = new Date('2026-12-22T22:30:00.000Z'); // 00:30 on the 23rd in Cairo
    expect(trialEndText({ method: 'none', trialEndsAt: late }, 'en')).toContain('23 December');
  });

  it.each(['ar', 'en'] as const)('the %s trial email prints the same sentence', lang => {
    for (const method of ['instapay', 'card', 'none'] as const) {
      const html = email(method, lang);
      expect(html).toContain(trialEndText({ method, trialEndsAt: end }, lang));
      expect(html).not.toMatch(FREE_PLAN);
    }
  });

  it.each(['ar', 'en'] as const)('no %s billing or setup text promises a free plan', lang => {
    const m = messages(lang);
    const { flow } = m.onboarding;
    const b = m.billing;
    const texts = [flow.plan, flow.billing, b.trial, b.pastDueBody, b.confirmCancel];
    texts.push(b.stateLine.awaiting_payment);
    for (const x of texts) {
      expect(x).toBeTruthy();
      expect(JSON.stringify(x)).not.toMatch(FREE_PLAN);
    }
  });
});
