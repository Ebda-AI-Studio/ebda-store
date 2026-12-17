/**
 * The note under a payment event is built from ALL recorded details: each key a writer stores is either worded for its event
 * type or goes, with its value, into the staff technical line. Nothing recorded can disappear. The keys are collected from the
 * writers themselves (apps/api and packages/repo/src/do: `details: {...}` literals, the `JSON.stringify({...})` and
 * `const details = {...}` of the raw SQL inserts), so a new key a writer adds is checked without anyone editing this file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PAYMENT_DETAILS_HIDDEN,
  PAYMENT_REASON_WORDS,
  paymentDetailsText,
  paymentTechnicalLine,
} from '../../packages/shared/src/payment-event-labels';

const ROOT = path.resolve(__dirname, '../..');
const latin = (s: string) => /[A-Za-z]/.test(s);

function sources(dir: string, out: string[] = []): string[] {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) sources(p, out);
    else if (/\.ts$/.test(f.name) && !/\.(test|spec)\.ts$/.test(f.name)) out.push(p);
  }
  return out;
}

/** The text of the `{ ... }` that opens at `open` (brace-balanced). */
function block(t: string, open: number): string {
  let depth = 0;
  for (let i = open; i < t.length; i++) {
    if (t[i] === '{') depth++;
    else if (t[i] === '}' && --depth === 0) return t.slice(open, i + 1);
  }
  return t.slice(open);
}

/** Every key of every details object the payment writers store. A word that is not really a key only adds a harmless check. */
function writtenDetailKeys(): Set<string> {
  const files = [
    ...sources(path.join(ROOT, 'apps/api/src')),
    ...sources(path.join(ROOT, 'packages/repo/src/do')),
  ].filter(f =>
    /(recordPaymentEvent|addPaymentEvent|INSERT INTO payment_events)/.test(
      fs.readFileSync(f, 'utf8')
    )
  );
  const keys = new Set<string>();
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(/(?:details: |JSON\.stringify\(|const details = )\{/g)) {
      const b = block(t, m.index! + m[0].length - 1);
      for (const k of b.matchAll(/(?:^|[{,\s])([A-Za-z_]\w*)\s*:(?!:)/g)) keys.add(k[1]);
      for (const k of b.matchAll(/[{,]\s*([A-Za-z_]\w*)\s*(?=[,}])/g)) keys.add(k[1]);
    }
  }
  return keys;
}

describe('every recorded detail is visible', () => {
  it('the collector finds the keys the writers store (the scan itself works)', () => {
    const keys = writtenDetailKeys();
    for (const must of [
      'providerStatus', // DO refund_completed, order.routes manual refresh
      'refundStatus', // DO webhook, flavour refund
      'ignored', // DO webhook
      'error', // refund_indeterminate, claim release
      'expectedFils', // DO paid-amount check
      'paidCurrency',
      'overMinor', // refund_exceeds_charge
      'level', // raw SQL insert (refund_over_reconciled)
      'planned', // raw SQL insert (const details)
      'flavour',
      'refundedAmount',
    ])
      expect([...keys], must).toContain(must);
    expect(keys.size).toBeGreaterThan(40);
  });

  it('every key is worded or shown with its value, in English and Arabic, on every kind of event', () => {
    const lost: string[] = [];
    for (const key of writtenDetailKeys()) {
      if (key in PAYMENT_DETAILS_HIDDEN) continue;
      for (const eventType of [
        'webhook',
        'refund',
        'refund_initiated',
        'status_change',
        'reconciliation',
      ])
        for (const locale of ['en', 'ar'] as const) {
          // a text value: shown as is, or the key and value in the staff line
          const text = `${paymentDetailsText({ [key]: 'SENTINEL-x' }, locale, eventType) ?? ''} ${paymentTechnicalLine(eventType, { [key]: 'SENTINEL-x' }, locale) ?? ''}`;
          if (!text.includes('SENTINEL-x')) lost.push(`${eventType}/${locale}/${key} (text)`);
          // a number: worded as money (12345 minor = 123.45) or shown as is
          const num = `${paymentDetailsText({ [key]: 12345 }, locale, eventType) ?? ''} ${paymentTechnicalLine(eventType, { [key]: 12345 }, locale) ?? ''}`;
          if (!/123\.45|12345/.test(num)) lost.push(`${eventType}/${locale}/${key} (number)`);
        }
    }
    expect(lost).toEqual([]);
  });

  it('the hidden list is short and every entry has a reason (secrets or personal data)', () => {
    const entries = Object.entries(PAYMENT_DETAILS_HIDDEN);
    expect(entries.length).toBeLessThanOrEqual(5);
    for (const [k, why] of entries) expect(why, k).toMatch(/personal data|secret/);
    // and a hidden key never reaches either line
    for (const k of Object.keys(PAYMENT_DETAILS_HIDDEN)) {
      expect(paymentDetailsText({ [k]: 'u-123' }, 'en', 'refund_reconciled') ?? '').not.toContain(
        'u-123'
      );
      expect(paymentTechnicalLine('refund_reconciled', { [k]: 'u-123' }, 'en') ?? '').not.toContain(
        'u-123'
      );
    }
  });

  it('null, empty and missing values are not recorded facts and add nothing', () => {
    expect(
      paymentTechnicalLine('webhook', { reportedAmount: null, flavour: 'refund', x: '' }, 'en')
    ).toBeNull();
  });
});

describe('a refund status is never worded as a payment status', () => {
  // the exact details the writers store
  const executed = { claimId: 'c1', refundId: 'rf1', providerStatus: 'completed' }; // packages/repo/src/do/payments.ts:704 (refund_completed)
  const refreshed = {
    reason: 'manual_refund_status_refresh',
    providerStatus: 'completed',
    refundId: 'rf1',
    outcome: 'applied',
  }; // apps/api/src/routes/order.routes.ts:1770 (reconciliation)
  const refreshedTotals = {
    reason: 'manual_refund_status_refresh',
    providerStatus: 'completed',
    refundId: 'rf1',
    refundedAmount: 5000,
  }; // order.routes.ts:1890

  for (const locale of ['en', 'ar'] as const)
    it(`completed means refunded, never Paid (${locale})`, () => {
      for (const [type, d] of [
        ['refund_completed', executed],
        ['reconciliation', refreshed],
        ['reconciliation', refreshedTotals],
      ] as const) {
        const note = paymentDetailsText(d, locale, type) ?? '';
        expect(note, `${type} ${JSON.stringify(d)}`).not.toMatch(/\bPaid\b|تم الدفع/);
        expect(note).toContain(locale === 'ar' ? 'الاسترداد اتنفّذ' : 'The refund was completed');
      }
      expect(paymentDetailsText(refreshedTotals, locale, 'reconciliation')).toContain('50.00');
    });

  it('sent, completed and failed each have their own words; failed is a warning; an unknown one is neutral plus the code', () => {
    const say = (status: string, type = 'refund_completed') =>
      paymentDetailsText({ providerStatus: status }, 'en', type) ?? '';
    expect(say('pending')).toMatch(/sent; the provider has not confirmed/);
    expect(say('completed')).toBe('The refund was completed');
    expect(say('failed')).toMatch(/^Warning: the refund failed/);
    expect(paymentDetailsText({ providerStatus: 'failed' }, 'ar', 'refund_completed')).toMatch(
      /^تحذير/
    );
    expect(say('weird_state')).toBe('The provider reported a status we do not recognise');
    expect(paymentTechnicalLine('refund_completed', { providerStatus: 'weird_state' }, 'en')).toBe(
      'Technical: provider status: weird_state'
    );
    // a PAYMENT event keeps the payment words
    expect(paymentDetailsText({ providerStatus: 'completed' }, 'en', 'reconciliation')).toBe(
      'Provider status: Paid'
    );
  });

  it('a provider notice that a refund failed, and one that was ignored, say so', () => {
    const failed = {
      flavour: 'refund',
      refundId: 'rf1',
      refundStatus: 'failed',
      reportedAmount: 2500,
    };
    expect(paymentDetailsText(failed, 'en', 'webhook')).toMatch(
      /^Warning: the refund failed.*Refund notice/
    );
    expect(paymentDetailsText(failed, 'ar', 'webhook')).toContain('تحذير: الاسترداد فشل');
    expect(paymentDetailsText(failed, 'en', 'webhook')).toContain(
      'Reported by the provider: 25.00'
    );
    const ignored = {
      ignored: 'would_downgrade_captured_payment',
      webhookStatus: 'pending',
      webhookEvent: 'x',
    };
    expect(paymentDetailsText(ignored, 'en', 'webhook')).toMatch(/^Not applied/);
    expect(paymentTechnicalLine('webhook', ignored, 'en')).toBe(
      'Technical: webhookStatus: pending · webhookEvent: x'
    );
  });

  it('a failed refund request keeps its error text for staff and its amount for everyone', () => {
    const d = { claimId: 'c1', error: 'Provider said: insufficient balance' };
    expect(paymentTechnicalLine('refund_indeterminate', d, 'en')).toContain(
      'error: Provider said: insufficient balance'
    );
    expect(paymentDetailsText({ refundId: 'r', amount: 7500 }, 'en', 'refund')).toBe(
      'Amount: 75.00'
    );
  });
});

describe('the amount warnings show what is needed to act', () => {
  it('a mismatch shows expected and received, each with its currency', () => {
    const d = {
      reason: 'paid_currency_mismatch',
      expectedFils: 10000,
      expectedCurrency: 'EGP',
      paidAmountFils: 5000,
      paidCurrency: 'USD',
      webhookEvent: 'TRANSACTION',
    };
    const en = paymentDetailsText(d, 'en', 'reconciliation')!;
    expect(en).toMatch(/^Warning/);
    expect(en).toContain('Expected: 100.00 EGP');
    expect(en).toContain('Paid: 50.00 USD');
    const ar = paymentDetailsText(d, 'ar', 'reconciliation')!;
    expect(ar).toContain('المتوقع: 100.00 EGP');
    expect(ar).toContain('اللي اتدفع: 50.00 USD');
    // an amount that was not stated is not shown as zero, and its currency is not lost
    const missing = {
      reason: 'paid_amount_missing',
      expectedFils: 10000,
      expectedCurrency: 'EGP',
      paidAmountFils: null,
      paidCurrency: 'EGP',
    };
    expect(paymentDetailsText(missing, 'en', 'reconciliation')).not.toContain('Paid:');
    expect(paymentTechnicalLine('reconciliation', missing, 'en')).toBe(
      'Technical: paidCurrency: EGP'
    );
  });
});

describe('no Arabic output carries English words of ours', () => {
  it('the refund status, ignored and amount words are Arabic', () => {
    const samples: Array<[string, Record<string, unknown>]> = [
      ['refund_completed', { providerStatus: 'pending' }],
      ['refund_completed', { providerStatus: 'completed' }],
      ['refund_completed', { providerStatus: 'failed' }],
      ['webhook', { flavour: 'refund', refundStatus: 'failed', reportedAmount: 100 }],
      ['webhook', { ignored: 'late_capture_already_held' }],
      ['webhook', { ignored: 'closed_by_cash_switch' }],
      ['reconciliation', { reason: 'provider_rejected', amount: 100 }],
      ['webhook_confirmed', { source: 'gateway' }],
    ];
    for (const [type, d] of samples)
      expect(latin(paymentDetailsText(d, 'ar', type) ?? ''), `${type} ${JSON.stringify(d)}`).toBe(
        false
      );
    expect(Object.keys(PAYMENT_REASON_WORDS).length).toBeGreaterThan(30);
  });
});
