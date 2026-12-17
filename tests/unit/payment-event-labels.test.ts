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

/** Event types: the union the service declares, the refund-attempt constants, and every literal handed to a recorder. */
function writtenEventTypes(): Set<string> {
  const found = new Set<string>();
  const svc = read('apps/api/src/services/payment-event.service.ts');
  const union = /export type PaymentEventType =([\s\S]*?);/.exec(svc)![1];
  for (const m of union.matchAll(/'([a-z_]+)'/g)) found.add(m[1]);
  for (const m of read('apps/api/src/services/payment-providers/refund-outcome.ts').matchAll(
    /_EVENT = '([a-z_]+)'/g
  ))
    found.add(m[1]);
  for (const f of api) {
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(
      /recordPaymentEvent(?:ForStore)?\(\{[\s\S]{0,400}?eventType:\s*'([a-z_]+)'/g
    ))
      found.add(m[1]);
  }
  return found;
}

/** `reason: '<code>'` written in the payment / refund code (a payment event's details). */
function writtenReasons(): Set<string> {
  const files = api.filter(f =>
    /(payment-providers\/|payment-confirm\.service|services\/order\.service|routes\/order\.routes|routes\/payment\.routes|refund-claim-stuck-sweep|payment-reconcile-sweep|order-auto-cancel-unpaid|payment-webhook-process|services\/return\.service)/.test(
      f
    )
  );
  const found = new Set<string>();
  for (const f of files)
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/reason: '([a-z][a-z_]*)'/g))
      found.add(m[1]);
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
    ])
      expect([...types], must).toContain(must);
    expect(writtenReasons().size).toBeGreaterThan(12);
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
    expect(paymentDetailsText('a free text string', 'en')).toBeNull();
    expect(paymentDetailsText({ weird: 1 }, 'en')).toBeNull();
  });

  it('the webhook check sentences the code stores are mapped by their start', () => {
    const t = paymentDetailsText(
      { reason: 'delivery said payment pending; gateway record payment completed applied' },
      'en'
    )!;
    expect(t).not.toContain('gateway record');
    expect(paymentDetailsText({ reason: 'gateway record payment completed' }, 'ar')).toMatch(
      /[؀-ۿ]/
    );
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
    ])
      expect(page, fn).toContain(fn);
    expect(page).not.toMatch(/eventType\.replace\(/);
    expect(page).not.toMatch(/>\{(event\.)?(from|to|fromStatus|toStatus)\}</);
    expect(page).not.toContain('JSON.stringify(d)');
  });
});
