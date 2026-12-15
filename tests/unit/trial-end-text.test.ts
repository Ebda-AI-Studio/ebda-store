import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// The email template imports the shared package; read its SOURCE so this test never depends on a built dist/.
vi.mock('@ebda/shared', async () => await import('../../packages/shared/src/index'));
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
const FREE_PLAN =
  /free plan|returns to free|moves to free|الباقة المجانية|للباقة المجانية|باقتك المجانية|للمجانية/i;
const end = new Date('2026-12-22T10:00:00.000Z');
const email = (method: 'instapay' | 'card' | 'none' | 'cancelled', lang: 'ar' | 'en') =>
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
      // The sign-up line is the register's exact sentence (it says when you choose how to pay and that nothing is charged
      // today); the trial length is stated at the plan step below.
      expect(signup.subtitle).toBeTruthy();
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

  it.each(['ar', 'en'] as const)('%s: cancelled during the trial: it ends with it', lang => {
    const text = trialEndText({ method: 'cancelled', trialEndsAt: end }, lang);
    expect(text).toContain(lang === 'ar' ? '22 ديسمبر 2026' : '22 December 2026');
    expect(text).not.toMatch(/25 |receipt|إيصال|payment is due|ميعاد دفع/);
    expect(text).toMatch(lang === 'ar' ? /مش هيستقبل طلبات جديدة/ : /takes no new orders/);
    expect(email('cancelled', lang)).toContain(text);
  });

  it.each([
    ['ar', new RegExp(`وقدامك ${INSTAPAY_GRACE_DAYS} أيام كمان`)],
    ['en', new RegExp(`you have ${INSTAPAY_GRACE_DAYS} more days`)],
  ])('the %s help page names the same days', (lang, days) => {
    const page = join(ROOT, `apps/help/content/${lang}/plans-and-billing.mdx`);
    const help = readFileSync(page, 'utf8');
    expect(help).toMatch(days);
    expect(help).toMatch(lang === 'ar' ? /لغيت اشتراكك أثناء التجربة/ : /cancelled your plan/);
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

describe('InstaPay receipt and the other free-plan texts', () => {
  it.each([
    [
      'ar',
      'هيقف مؤقتًا، ومنتجاتك وطلباتك هتفضل محفوظة. لو بعت إيصال إنستاباي ولسه بنراجعه، متجرك بيفضل مفتوح لحد ما نرد عليك. لو رفضنا إيصالين لنفس ميعاد الدفع، الإيصال اللي بعدهم مش هيأجل وقف المتجر.',
    ],
    [
      'en',
      'your store is paused. Your products and orders are kept. If you sent an InstaPay receipt and we are still checking it, your store stays open until we answer. After two rejected receipts for the same due date, another receipt does not delay the pause.',
    ],
  ] as const)(
    '%s: a receipt we still check keeps the store open, said after the pause',
    (lang, s) => {
      expect(trialEndText({ method: 'instapay', trialEndsAt: end }, lang)).toContain(s);
      expect(unpaidRenewalText(end, lang)).toContain(s);
      expect(email('instapay', lang)).toContain(s);
      for (const method of ['card', 'none', 'cancelled'] as const)
        expect(trialEndText({ method, trialEndsAt: end }, lang)).not.toMatch(/receipt|إيصال/);
    }
  );

  it.each(['ar', 'en'] as const)(
    '%s: "stays open while we check" is printed only when it is true for the shop (one rule, receiptSentenceTrue)',
    lang => {
      const stays = lang === 'ar' ? 'متجرك بيفضل مفتوح' : 'your store stays open until we answer';
      const text = (receipt?: { waiting: boolean; keepsOpen: boolean }) =>
        trialEndText({ method: 'instapay', trialEndsAt: end, receipt }, lang);
      // a receipt that waits but cannot keep the store open (used reference, transfer too old): the sentence would be false
      expect(text({ waiting: true, keepsOpen: false })).not.toContain(stays);
      // the rest of the text stays: the pause date and "upload early"
      expect(text({ waiting: true, keepsOpen: false })).toContain(
        lang === 'ar' ? 'ارفع إيصال انستاباي بدري' : 'Upload your InstaPay receipt early'
      );
      expect(text({ waiting: true, keepsOpen: true })).toContain(stays);
      expect(text({ waiting: false, keepsOpen: false })).toContain(stays);
      expect(text()).toContain(stays);
    }
  );

  it('InstaPay texts say: upload the receipt early; card and no-method texts do not', () => {
    expect(trialEndText({ method: 'instapay', trialEndsAt: end }, 'en')).toContain(
      'Upload your InstaPay receipt early'
    );
    expect(trialEndText({ method: 'instapay', trialEndsAt: end }, 'ar')).toContain(
      'ارفع إيصال انستاباي بدري'
    );
    expect(unpaidRenewalText(end, 'en')).toContain('Upload your InstaPay receipt early');
    for (const method of ['card', 'none'] as const) {
      expect(trialEndText({ method, trialEndsAt: end }, 'en')).not.toContain('receipt');
    }
  });

  it.each(['ar', 'en'] as const)(
    'no %s admin text sends a canceled or refunded store to a free plan',
    lang => {
      const flat: string[] = [];
      const walk = (v: unknown, path: string) => {
        if (typeof v === 'string') {
          if (!path.endsWith('.comped')) flat.push(`${path}=${v}`);
        } else if (v && typeof v === 'object') {
          for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
        }
      };
      walk(messages(lang), lang);
      expect(
        flat.filter(s => FREE_PLAN.test(s) && /billing|Refund|refund|stateLine/.test(s))
      ).toEqual([]);
    }
  );

  it('the assistant cancel summary does not promise a free plan', () => {
    const src = readFileSync(
      join(ROOT, 'apps/api/src/smart-layer/tools/account-billing.tools.ts'),
      'utf8'
    );
    expect(src).not.toMatch(/drops to the free plan|للباقة المجانية/);
  });
});

describe('sample values are Egyptian', () => {
  it.each(['ar', 'en'] as const)('every %s place sample names an Egyptian place', lang => {
    const egypt = /Egypt|Cairo|Nasr City|Ramadan|مصر|القاهرة|مدينة نصر|العاشر/;
    const seen: string[] = [];
    const bad: string[] = [];
    const walk = (v: unknown, path: string) => {
      if (typeof v === 'string') {
        if (/(country|city|district)(En|Ar)Sample$|addressSample$/.test(path)) {
          seen.push(path);
          if (!egypt.test(v)) bad.push(`${path}=${v}`);
        }
      } else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
      }
    };
    walk(messages(lang), lang);
    expect(seen.length).toBeGreaterThanOrEqual(7);
    expect(bad).toEqual([]);
  });
});
