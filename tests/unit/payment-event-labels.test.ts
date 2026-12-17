/**
 * Every payment event the API writes, every payment status and every reason it records has English and Arabic words, and the
 * payment-events timeline on the order page prints none of them raw. Collected from the real sources, so a new event type or
 * reason with no entry fails here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PAYMENT_EVENT_TYPE_LABELS,
  PAYMENT_REASON_WORDS,
  PAYMENT_STATUS_WORDS,
  paymentDetailsText,
  paymentEventLabel,
  paymentProviderName,
  paymentStatusWord,
  paymentTechnicalLine,
} from '../../packages/shared/src/payment-event-labels';

const ROOT = path.resolve(__dirname, '../..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const hasArabic = (s: string) => /[؀-ۿ]/.test(s);
const latin = (s: string) => /[A-Za-z]/.test(s);

function sources(dir: string, out: string[] = []): string[] {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) sources(p, out);
    else if (/\.ts$/.test(f.name) && !/\.(test|spec)\.ts$/.test(f.name)) out.push(p);
  }
  return out;
}
const api = sources(path.join(ROOT, 'apps/api/src'));
// the store's Durable Object money layer writes payment_events too (helper calls AND raw SQL inserts)
const doFiles = sources(path.join(ROOT, 'packages/repo/src/do'));
const text = (f: string) => fs.readFileSync(f, 'utf8');

/** Event types: the union the service declares, the refund-attempt constants, and every literal handed to a recorder. */
function writtenEventTypes(): Set<string> {
  const found = new Set<string>();
  const svc = read('apps/api/src/services/payment-event.service.ts');
  const union = /export type PaymentEventType =([\s\S]*?);/.exec(svc)![1];
  for (const m of union.matchAll(/'([a-z_]+)'/g)) found.add(m[1]);
  for (const f of [...api, ...doFiles]) {
    const t = text(f);
    // `FOO_EVENT = 'refund_x'` constants, wherever they live
    for (const m of t.matchAll(/REFUND_[A-Z_]*_EVENT = '([a-z_]+)'/g)) found.add(m[1]);
    // `eventType: 'x'` handed to a recorder (API recorders and the DO's addPaymentEvent)
    for (const m of t.matchAll(
      /(?:recordPaymentEvent(?:ForStore)?|addPaymentEvent)\([^)]{0,40}\{[\s\S]{0,500}?eventType:\s*'([a-z_]+)'/g
    ))
      found.add(m[1]);
  }
  // raw SQL: INSERT INTO payment_events (...) VALUES (?, ?, ?, ?, 'the_type', ...)
  for (const f of doFiles)
    for (const m of text(f).matchAll(
      /INSERT INTO payment_events[\s\S]{0,400}?VALUES \([^)]*?'([a-z_]+)'/g
    ))
      found.add(m[1]);
  return found;
}

/**
 * Reasons a payment event can carry: `reason: 'x'` literals, `..._REASON = 'x'` constants, the codes passed as a function
 * argument to the refund-claim release, and the typed union of the paid-amount check. API payment code and the whole DO layer.
 */
function writtenReasons(): Set<string> {
  const files = api.filter(f =>
    /(payment-providers\/|payment-confirm\.service|services\/order\.service|routes\/order\.routes|routes\/payment\.routes|refund-claim-stuck-sweep|payment-reconcile-sweep|order-auto-cancel-unpaid|payment-webhook-process|services\/return\.service)/.test(
      f
    )
  );
  const found = new Set<string>();
  // the DO files that write payment events (the others use `reason:` for other things: backorder, payout plans)
  const doPayment = doFiles.filter(f =>
    /\/(payments|refundable|refund-reconcile|instapay-receipts|order-status)\.ts$/.test(f)
  );
  // stock-books.ts also flags statement rows with a `reason:` that is not a payment note: only its event `details` count
  for (const f of doFiles.filter(f => f.endsWith('/stock-books.ts')))
    for (const m of text(f).matchAll(/details: \{ reason: '([a-z][a-z_]*)'/g)) found.add(m[1]);
  for (const f of [...files, ...doPayment]) {
    const t = text(f);
    for (const m of t.matchAll(/reason: '([a-z][a-z_]*)'/g)) found.add(m[1]);
    for (const m of t.matchAll(/_REASON = '([a-z][a-z_]*)'/g)) found.add(m[1]);
    // `release('x', err)` / `releaseClaim('x', err)`: the reason is a function argument
    for (const m of t.matchAll(/\b(?:release|releaseClaim)\(\s*'([a-z][a-z_]*)'/g)) found.add(m[1]);
    // `const mismatch: null | 'a' | 'b' = ...` (the paid-amount check)
    for (const m of t.matchAll(/const mismatch:([^=]*)=/g))
      for (const c of m[1].matchAll(/'([a-z_]+)'/g)) found.add(c[1]);
  }
  // not payment-event notes: a test marker, and "no reason"
  for (const skip of ['none', 'test']) found.delete(skip);
  return found;
}

describe('payment event words', () => {
  it('finds the event types and reasons the code writes (the scan itself works)', () => {
    const types = writtenEventTypes();
    for (const must of [
      'created',
      'status_change',
      'refund',
      'refund_initiated',
      'webhook_corrected',
      'refund_reconcile_review',
      // written only by the store's Durable Object money layer (packages/repo/src/do), one of them by raw SQL
      'refund_exceeds_charge',
      'late_capture_refunded',
      'refund_over_reconciled',
    ])
      expect([...types], must).toContain(must);
    const reasons = writtenReasons();
    expect(reasons.size).toBeGreaterThan(12);
    for (const must of [
      'late_capture_after_cash', // DO `reason: '...'`
      'paid_amount_missing', // DO typed union
      'refund_journal_clamped', // DO, raw SQL insert path
      'completed_payment_on_cancelled_order', // API constant
      'provider_unavailable', // function argument
      'provider_rejected', // function argument
    ])
      expect([...reasons], must).toContain(must);
  });

  it('every event type the API writes has English and Arabic words', () => {
    const missing = [...writtenEventTypes()].filter(t => {
      const l = PAYMENT_EVENT_TYPE_LABELS[t];
      return !l || !l.en.trim() || !hasArabic(l.ar);
    });
    expect(missing).toEqual([]);
  });

  it('every reason the payment code writes has English and Arabic words', () => {
    const missing = [...writtenReasons()].filter(r => {
      const l = PAYMENT_REASON_WORDS[r];
      return !l || !l.en.trim() || !hasArabic(l.ar);
    });
    expect(missing).toEqual([]);
  });

  it('every payment status (the enum) has words', () => {
    const schema = read('packages/database/prisma/schema.prisma');
    const body = /enum PaymentStatus \{([\s\S]*?)\}/.exec(schema)![1];
    const statuses = body
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean);
    expect(statuses.length).toBeGreaterThan(5);
    for (const s of statuses) {
      expect(PAYMENT_STATUS_WORDS[s], s).toBeTruthy();
      expect(hasArabic(paymentStatusWord(s, 'ar')), s).toBe(true);
    }
  });

  it('no Arabic word carries English', () => {
    const all = [
      ...Object.values(PAYMENT_EVENT_TYPE_LABELS),
      ...Object.values(PAYMENT_STATUS_WORDS),
      ...Object.values(PAYMENT_REASON_WORDS),
    ];
    expect(all.filter(w => latin(w.ar)).map(w => w.ar)).toEqual([]);
  });

  it('a pending request is not worded as done, and a request is not worded as received', () => {
    expect(paymentStatusWord('pending', 'en')).toBe('Pending');
    expect(paymentEventLabel('refund_initiated', 'en')).toMatch(/requested/i);
    expect(paymentEventLabel('refund_initiated', 'en')).not.toMatch(/refunded|completed|sent/i);
    expect(paymentEventLabel('refund_initiated', 'ar')).toContain('طُلب');
    expect(paymentEventLabel('refund_failed', 'en')).toMatch(/failed/i);
    expect(paymentEventLabel('webhook', 'en')).toMatch(/received/i);
    expect(paymentEventLabel('webhook', 'en')).not.toMatch(/paid|completed|confirmed/i);
  });

  it('an unknown code reads as a neutral sentence, never as the raw code', () => {
    expect(paymentEventLabel('brand_new_event', 'en')).toBe('Payment update');
    expect(paymentEventLabel('brand_new_event', 'ar')).toBe('تحديث على الدفعة');
    expect(paymentStatusWord('mystery_state', 'en')).toBe('Other status');
    expect(paymentProviderName('mystery_pay', 'en')).toBe('Payment provider');
    for (const l of ['en', 'ar'] as const) {
      const t = paymentDetailsText({ reason: 'some_new_reason', providerStatus: 'MYSTERY_X' }, l)!;
      expect(t).not.toContain('some_new_reason');
      expect(t).not.toContain('MYSTERY_X');
      expect(t.length).toBeGreaterThan(10);
    }
    // a plain string or an object with keys we do not word is never dropped: it goes to the staff line
    expect(paymentDetailsText('a free text string', 'en')).toBeNull();
    expect(paymentTechnicalLine('status_change', 'a free text string', 'en')).toBe(
      'Technical: details: a free text string'
    );
    expect(paymentTechnicalLine('status_change', { weird: 1 }, 'en')).toBe('Technical: weird: 1');
  });

  it('the webhook check sentences the code stores add no note beyond the event label, and print no stored text', () => {
    expect(
      paymentDetailsText(
        { reason: 'delivery said payment pending; gateway record payment completed applied' },
        'en',
        'webhook_corrected'
      )
    ).toBeNull();
    expect(
      paymentDetailsText({ reason: 'gateway record payment completed' }, 'ar', 'webhook_confirmed')
    ).toBeNull();
    // the sentence the code stored is recorded: it goes, in full, to the staff line
    expect(
      paymentTechnicalLine(
        'webhook_confirmed',
        { reason: 'gateway record payment completed' },
        'en'
      )
    ).toBe('Technical: reason: gateway record payment completed');
  });

  it('a warning reads as a warning, in both languages', () => {
    for (const code of ['refund_exceeds_charge', 'refund_over_reconciled']) {
      expect(paymentEventLabel(code, 'en'), code).toMatch(/^Warning/);
      expect(paymentEventLabel(code, 'ar'), code).toMatch(/^تحذير/);
    }
    for (const code of [
      'late_capture_after_cash',
      'completed_payment_on_cancelled_order',
      'provider_rejected',
      'provider_unavailable',
      'paid_amount_mismatch',
      'paid_amount_missing',
      'paid_currency_mismatch',
      'refund_journal_clamped',
    ]) {
      expect(PAYMENT_REASON_WORDS[code].en, code).toMatch(/^Warning/);
      expect(PAYMENT_REASON_WORDS[code].ar, code).toMatch(/^تحذير/);
    }
    // a late payment after cash says the order was NOT marked paid and what to do, and is not routine
    expect(PAYMENT_REASON_WORDS.late_capture_after_cash.en).toMatch(
      /refund the customer or cancel/
    );
    expect(PAYMENT_REASON_WORDS.provider_rejected.en).toMatch(/refused/);
    expect(PAYMENT_REASON_WORDS.provider_unavailable.en).toMatch(/could not be reached/);
  });

  it('the over-refund events keep the recorded amounts (piasters shown as pounds)', () => {
    const t = paymentDetailsText(
      {
        refundId: 'r1',
        eventMinor: 5000,
        settledMinor: 12000,
        chargedMinor: 10000,
        overMinor: 2000,
      },
      'en',
      'refund_exceeds_charge'
    )!;
    expect(t).toContain('Charged: 100.00');
    expect(t).toContain('Refunds reported: 120.00');
    expect(t).toContain('Over by: 20.00');
    expect(t).not.toContain('r1');
    const ar = paymentDetailsText(
      { level: 'x', chargedMinor: 10000, refundedMinor: 15000, overMinor: 5000 },
      'ar',
      'refund_over_reconciled'
    )!;
    expect(ar).toContain('الزيادة: 50.00');
  });

  it('a reason a person typed on a refund request is shown as typed; on any other event it is not', () => {
    const typed = { refundId: 'r1', amount: 5000, reason: 'customer changed their mind' };
    expect(paymentDetailsText(typed, 'en', 'refund')).toBe(
      'customer changed their mind, Amount: 50.00'
    );
    expect(paymentDetailsText({ ...typed, reason: 'غيّر رأيه' }, 'ar', 'refund_initiated')).toBe(
      'غيّر رأيه، المبلغ: 50.00'
    );
    // another event type never prints free text: it reads as the neutral sentence
    expect(paymentDetailsText(typed, 'en', 'status_change')).toBe(
      'Details recorded, Amount: 50.00'
    );
    // a known code on a refund request still gets its words
    expect(paymentDetailsText({ reason: 'provider_rejected' }, 'en', 'refund_initiated')).toMatch(
      /^Warning/
    );
  });

  it('an unknown code keeps the neutral sentence AND leaves the code in a small line for staff', () => {
    expect(paymentTechnicalLine('brand_new_event', null, 'en')).toBe(
      'Technical: event: brand_new_event'
    );
    expect(
      paymentTechnicalLine(
        'status_change',
        { reason: 'some_new_reason', providerStatus: 'MYSTERY_X' },
        'en'
      )
    ).toBe('Technical: reason: some_new_reason · provider status: MYSTERY_X');
    expect(paymentTechnicalLine('status_change', { reason: 'some_new_reason' }, 'ar')).toMatch(
      /^للمتابعة الفنية: reason: some_new_reason$/
    );
    // known codes and person-typed refund reasons: nothing left over for the staff line
    expect(paymentTechnicalLine('refund', { reason: 'typed by a person' }, 'en')).toBeNull();
    expect(paymentTechnicalLine('status_change', { reason: 'switched_to_cash' }, 'en')).toBeNull();
    // the main text is still the neutral sentence
    expect(paymentEventLabel('brand_new_event', 'en')).toBe('Payment update');
  });

  it('known providers are named as the store shows them, in the UI language', () => {
    expect(paymentProviderName('paymob', 'en')).toBe('Paymob');
    expect(hasArabic(paymentProviderName('instapay', 'ar'))).toBe(true);
    expect(hasArabic(paymentProviderName('cod', 'ar'))).toBe(true);
  });

  it('the timeline page reads the shared words and prints no stored code', () => {
    const page = read('apps/admin/src/components/payment-events/PaymentEventsTimeline.tsx');
    for (const fn of [
      'paymentEventLabel',
      'paymentStatusWord',
      'paymentDetailsText',
      'paymentProviderName',
      'paymentTechnicalLine',
    ])
      expect(page, fn).toContain(fn);
    expect(page).not.toMatch(/eventType\.replace\(/);
    expect(page).not.toMatch(/>\{(event\.)?(from|to|fromStatus|toStatus)\}</);
    expect(page).not.toContain('JSON.stringify(d)');
  });
});
