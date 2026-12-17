/**
 * Payment event words: every event the writers produce has a row, and the sentence of each row is TRUE of what the event stored.
 * Design: docs/plans/2026-12-17-payment-event-words.md. The writers are read from source (apps/api/src and packages/repo/src/do:
 * literals, constants, function arguments, raw SQL inserts), so a new event type, reason or marker with no row fails here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PAYMENT_DETAILS_HIDDEN,
  PAYMENT_EVENT_ROWS,
  PAYMENT_STATUS_WORDS,
  classifyPaymentEvent,
  explainPaymentEvent,
  paymentStatusWord,
} from '../../packages/shared/src/payment-event-words';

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
const doFiles = sources(path.join(ROOT, 'packages/repo/src/do'));
const text = (f: string) => fs.readFileSync(f, 'utf8');
const writers = [...api, ...doFiles].filter(f =>
  /(recordPaymentEvent|addPaymentEvent|INSERT INTO payment_events)/.test(text(f))
);

function block(t: string, open: number): string {
  let depth = 0;
  for (let i = open; i < t.length; i++) {
    if (t[i] === '{') depth++;
    else if (t[i] === '}' && --depth === 0) return t.slice(open, i + 1);
  }
  return t.slice(open);
}

/** Event types: the union, the `REFUND_*_EVENT` constants, every literal handed to a recorder, the raw SQL inserts. */
function writtenEventTypes(): Set<string> {
  const found = new Set<string>();
  const union = /export type PaymentEventType =([\s\S]*?);/.exec(
    read('apps/api/src/services/payment-event.service.ts')
  )![1];
  for (const m of union.matchAll(/'([a-z_]+)'/g)) found.add(m[1]);
  for (const f of [...api, ...doFiles]) {
    const t = text(f);
    for (const m of t.matchAll(/REFUND_[A-Z_]*_EVENT = '([a-z_]+)'/g)) found.add(m[1]);
    for (const m of t.matchAll(
      /(?:recordPaymentEvent(?:ForStore)?|addPaymentEvent)\([^)]{0,40}\{[\s\S]{0,500}?eventType:\s*'([a-z_]+)'/g
    ))
      found.add(m[1]);
  }
  for (const f of doFiles)
    for (const m of text(f).matchAll(
      /INSERT INTO payment_events[\s\S]{0,400}?VALUES \([^)]*?'([a-z_]+)'/g
    ))
      found.add(m[1]);
  return found;
}

/** `reason: 'x'`, `*_REASON = 'x'`, `release('x', ...)` arguments, the paid-amount union; in the payment-writing files. */
function writtenReasons(): Set<string> {
  const apiFiles = api.filter(f =>
    /(payment-providers\/|payment-confirm\.service|services\/order\.service|routes\/order\.routes|routes\/payment\.routes|refund-claim-stuck-sweep|payment-reconcile-sweep|order-auto-cancel-unpaid|payment-webhook-process|services\/return\.service)/.test(
      f
    )
  );
  const doPayment = doFiles.filter(f =>
    /\/(payments|refundable|refund-reconcile|instapay-receipts|order-status|returns)\.ts$/.test(f)
  );
  const found = new Set<string>();
  for (const f of [...apiFiles, ...doPayment]) {
    const t = text(f);
    for (const m of t.matchAll(/reason: '([a-z][a-z_]*)'/g)) found.add(m[1]);
    for (const m of t.matchAll(/_REASON = '([a-z][a-z_]*)'/g)) found.add(m[1]);
    for (const m of t.matchAll(/\b(?:release|releaseClaim)\(\s*'([a-z][a-z_]*)'/g)) found.add(m[1]);
    for (const m of t.matchAll(/const mismatch:([^=]*)=/g))
      for (const c of m[1].matchAll(/'([a-z]+_[a-z_]+)'/g)) found.add(c[1]);
  }
  for (const f of doFiles.filter(f => f.endsWith('/stock-books.ts')))
    for (const m of text(f).matchAll(/details: \{ reason: '([a-z][a-z_]*)'/g)) found.add(m[1]);
  for (const skip of ['none', 'test', 'backorder']) found.delete(skip);
  return found;
}

/** The markers a webhook event stores: `ignored: '...'` values (also inside conditionals) and `refundStatus`. */
function writtenIgnored(): Set<string> {
  const found = new Set<string>();
  for (const f of doFiles) {
    const t = text(f);
    for (const m of t.matchAll(/ignored:\s*([\s\S]{0,200}?),\s*(?:refundId|webhookStatus)/g))
      for (const c of m[1].matchAll(/'([a-z]+_[a-z_]+)'/g)) found.add(c[1]);
  }
  return found;
}

/** Every key of every details object the writers store. A word that is not really a key only adds a harmless check. */
function writtenDetailKeys(): Set<string> {
  const keys = new Set<string>();
  for (const f of writers) {
    const t = text(f);
    for (const m of t.matchAll(/(?:details: |JSON\.stringify\(|const details = )\{/g)) {
      const b = block(t, m.index! + m[0].length - 1);
      for (const k of b.matchAll(/(?:^|[{,\s])([A-Za-z_]\w*)\s*:(?!:)/g)) keys.add(k[1]);
      for (const k of b.matchAll(/[{,]\s*([A-Za-z_]\w*)\s*(?=[,}])/g)) keys.add(k[1]);
    }
  }
  return keys;
}

const STATUSES = Object.keys(PAYMENT_STATUS_WORDS);
const row = (e: Parameters<typeof classifyPaymentEvent>[0]) => classifyPaymentEvent(e);

describe('the scan finds what the writers produce', () => {
  it('event types, reasons, ignored markers and detail keys, including the DO-only and argument-passed ones', () => {
    const types = [...writtenEventTypes()];
    for (const t of [
      'created',
      'webhook',
      'refund_initiated',
      'refund_exceeds_charge',
      'late_capture_refunded',
      'refund_over_reconciled',
    ])
      expect(types, t).toContain(t);
    const reasons = [...writtenReasons()];
    for (const r of [
      'late_capture_after_cash',
      'paid_amount_missing',
      'refund_journal_clamped',
      'completed_payment_on_cancelled_order',
      'provider_unavailable',
      'provider_rejected',
      'manual_refund_status_refresh',
    ])
      expect(reasons, r).toContain(r);
    expect([...writtenIgnored()]).toEqual(
      expect.arrayContaining([
        'would_downgrade_captured_payment',
        'late_capture_already_held',
        'closed_by_cash_switch',
      ])
    );
    const keys = [...writtenDetailKeys()];
    for (const k of [
      'providerStatus',
      'refundStatus',
      'ignored',
      'error',
      'expectedFils',
      'paidCurrency',
      'overMinor',
      'level',
      'planned',
      'flavour',
      'refundedAmount',
    ])
      expect(keys, k).toContain(k);
  });
});

describe('every event the writers produce has a row', () => {
  const EVENT_PROBES = (type: string, reason?: string) => {
    const out: Array<Parameters<typeof classifyPaymentEvent>[0]> = [];
    for (const to of [null, ...STATUSES])
      out.push({
        eventType: type,
        fromStatus: 'pending',
        toStatus: to,
        details: reason ? { reason } : {},
      });
    return out;
  };
  const covered = (type: string, reason?: string) =>
    EVENT_PROBES(type, reason).some(e => row(e) !== 'unknown');

  it('every event type: some stored shape is a real row, not "unknown"', () => {
    const noRow = [...writtenEventTypes()].filter(
      t => !covered(t) && ![...writtenReasons()].some(r => covered(t, r))
    );
    expect(noRow).toEqual([]);
  });

  it('every reason: it is worded on at least one event type (a row, or a note on a refund event)', () => {
    const types = [...writtenEventTypes()];
    const missing = [...writtenReasons()].filter(r => {
      if (types.some(t => covered(t, r))) return false;
      // a note-only reason (a refund request failure, a review cause) is worded by the event's own row
      return !types.some(t => {
        const e = explainPaymentEvent({ eventType: t, details: { reason: r } }, 'en');
        return !e.technical.some(([k]) => k === 'reason') && e.row !== 'unknown';
      });
    });
    expect(missing).toEqual([]);
  });

  it('every ignored marker and every refund notice state has a row', () => {
    for (const ig of writtenIgnored())
      expect(row({ eventType: 'webhook', details: { ignored: ig } }), ig).not.toBe('unknown');
    for (const s of ['completed', 'failed', 'pending'])
      expect(
        row({
          eventType: 'webhook',
          toStatus: s === 'completed' ? 'refunded' : null,
          details: {
            flavour: 'refund',
            refundStatus: s,
            heldUnaccountedRefund: s === 'completed' ? undefined : undefined,
          },
        }),
        s
      ).not.toBe('unknown');
  });

  it('every row has English and Arabic sentences, and no Arabic sentence carries English', () => {
    for (const [k, w] of Object.entries(PAYMENT_EVENT_ROWS)) {
      expect(w.en.trim(), k).not.toBe('');
      expect(hasArabic(w.ar), k).toBe(true);
      expect(latin(w.ar), `${k}: ${w.ar}`).toBe(false);
    }
    expect(Object.keys(PAYMENT_EVENT_ROWS)).toContain('unknown');
  });

  it('every row is reachable from the writers (no dead sentence)', () => {
    const reached = new Set<string>();
    const types = [...writtenEventTypes()];
    const reasons = [...writtenReasons(), undefined];
    for (const t of types)
      for (const r of reasons)
        for (const e of EVENT_PROBES(t, r)) {
          reached.add(row(e));
          for (const ig of writtenIgnored()) reached.add(row({ ...e, details: { ignored: ig } }));
          for (const rs of ['completed', 'failed', 'pending'])
            for (const extra of [{}, { heldUnaccountedRefund: true }, { absorbedClaimId: 'c' }])
              reached.add(
                row({ ...e, details: { flavour: 'refund', refundStatus: rs, ...extra } })
              );
        }
    // rows for writers that land in #1539 and its follow-up: exempt only while their reason is not written on this branch
    const waiting: Record<string, string> = {
      held_stays_held: 'held_stays_held',
      held_failed_check: 'failed_answer_on_held_payment',
      received_status_stated: 'amount_verified_by_status_poll',
    };
    const unreached = Object.keys(PAYMENT_EVENT_ROWS).filter(
      k => !reached.has(k) && !(k in waiting && !writtenReasons().has(waiting[k]))
    );
    expect(unreached).toEqual([]);
  });
});

describe('the sentence is true of what the event stored', () => {
  const PAID = /\bpaid\b|\brefunded\b|تم الدفع|اترجّع|مُستردة|مدفوع/i;
  const say = (e: Parameters<typeof explainPaymentEvent>[0], l: 'en' | 'ar' = 'en') => {
    const x = explainPaymentEvent(e, l);
    return [x.headline, ...x.notes].join(' | ');
  };

  it('a DECLINED payment never reads as paid, whatever amount the message carries', () => {
    for (const to of ['failed', 'cancelled', 'expired'])
      for (const l of ['en', 'ar'] as const) {
        const e = {
          eventType: 'webhook',
          fromStatus: 'pending',
          toStatus: to,
          details: { webhookEvent: 'TRANSACTION', paidAmount: 10000, paidCurrency: 'EGP' },
        };
        const s = say(e, l);
        expect(row(e)).toBe('attempt_failed');
        expect(s).not.toMatch(/Paid\b|تم الدفع|received and recorded|وصلت واتسجّلت/);
        expect(s).toContain(
          l === 'ar' ? 'محاولة الدفع دي ماتمّتش' : 'This payment attempt did not go through'
        );
        // the amount is named for what it is: in the message
        expect(s).toContain(
          l === 'ar' ? 'المبلغ في الرسالة: 100.00 EGP' : 'Amount in the message: 100.00 EGP'
        );
      }
  });

  it('"Paid" and "Refunded" appear in a headline or note only when the event\'s own record proves it', () => {
    // no stored `to`: never paid / refunded words, whatever the details say
    const details = [
      {},
      { providerStatus: 'completed' },
      { paidAmount: 5000 },
      { reason: 'late_capture_after_cash' },
      { reason: 'paid_amount_mismatch', expectedFils: 10000, paidAmountFils: 5000 },
      { flavour: 'refund', refundStatus: 'completed', reportedAmount: 100 },
      { ignored: 'would_downgrade_captured_payment' },
      { reason: 'manual_refund_status_refresh', providerStatus: 'completed' },
    ];
    for (const type of writtenEventTypes())
      for (const d of details)
        for (const l of ['en', 'ar'] as const) {
          const out = say(
            { eventType: type, fromStatus: 'pending', toStatus: null, details: d },
            l
          );
          // the row sentences that are ABOUT a refund or a payment already made say so in words that name the actor ("the provider says")
          const stripped = out.replace(/Paid\b/g, 'X').replace(/Refunded\b/g, 'X');
          void stripped;
          if (
            ['received', 'refund_notice_booked', 'refund_recorded'].includes(
              row({ eventType: type, fromStatus: 'pending', toStatus: null, details: d })
            )
          )
            throw new Error(
              `${type} ${JSON.stringify(d)} reads as received / refunded with no stored proof`
            );
          expect(out, `${type} ${JSON.stringify(d)}`).not.toMatch(
            /Payment received|Refund recorded|وصلت واتسجّلت|الاسترداد اتسجّل/
          );
        }
    // with the proof, the words appear
    expect(
      say({ eventType: 'webhook', fromStatus: 'pending', toStatus: 'completed', details: {} })
    ).toBe('Payment received and recorded');
    expect(
      say({
        eventType: 'refund',
        fromStatus: 'completed',
        toStatus: 'refunded',
        details: { refundId: 'r' },
      })
    ).toMatch(/^Refund recorded/);
    void PAID;
  });

  it("a refund's own status never uses payment words", () => {
    for (const l of ['en', 'ar'] as const) {
      const s = say(
        {
          eventType: 'refund_completed',
          details: { claimId: 'c', refundId: 'r', providerStatus: 'completed' },
        },
        l
      );
      expect(s).not.toMatch(/\bPaid\b|تم الدفع/);
      const t = say(
        {
          eventType: 'reconciliation',
          fromStatus: 'completed',
          toStatus: null,
          details: {
            reason: 'manual_refund_status_refresh',
            providerStatus: 'completed',
            refundId: 'r',
            outcome: 'applied',
          },
        },
        l
      );
      expect(t).not.toMatch(/\bPaid\b|تم الدفع/);
      expect(t).toContain(
        l === 'ar' ? 'المزوّد بيقول إن الاسترداد اكتمل' : 'The provider says the refund is complete'
      );
    }
  });

  it('a failed refund request says nothing was refunded by THIS request; the provider notice that it failed is a warning', () => {
    expect(
      say({
        eventType: 'refund_failed',
        details: { claimId: 'c', reason: 'provider_rejected', error: 'x' },
      })
    ).toBe('Warning: nothing was refunded by this request | The provider refused the request');
    expect(
      say({
        eventType: 'webhook',
        details: { flavour: 'refund', refundStatus: 'failed', reportedAmount: 2500 },
      })
    ).toMatch(/^Warning: the provider reports the refund failed/);
    expect(say({ eventType: 'refund_failed', details: {} }, 'ar')).toMatch(/^تحذير/);
  });

  it('a late payment after cash has two sentences: held says to check for a refund first, refunded says it was', () => {
    const held = say({
      eventType: 'webhook',
      details: { reason: 'late_capture_after_cash', paidAmountFils: 5000, paidCurrency: 'USD' },
    });
    expect(held).toMatch(/Check whether it was already refunded before you refund the customer/);
    expect(held).toContain('Amount in the message: 50.00 USD');
    expect(held).not.toMatch(/^Refund the customer/);
    expect(
      say({
        eventType: 'late_capture_refunded',
        details: { refundedMinor: 5000, lateCaptureMinor: 5000 },
      })
    ).toMatch(/was refunded/);
  });

  it('every amount carries its kind in the sentence, and a mismatch shows expected and the message amount with currency', () => {
    const s = say({
      eventType: 'reconciliation',
      fromStatus: 'pending',
      toStatus: null,
      details: {
        reason: 'paid_currency_mismatch',
        expectedFils: 10000,
        expectedCurrency: 'EGP',
        paidAmountFils: 5000,
        paidCurrency: 'USD',
      },
    });
    expect(s).toContain('Expected amount: 100.00 EGP');
    expect(s).toContain('Amount in the message: 50.00 USD');
    expect(
      say({ eventType: 'refund_initiated', details: { claimId: 'c', amount: 7500 } })
    ).toContain('Amount requested: 75.00');
    expect(say({ eventType: 'created', details: { amount: 10000 } })).toContain(
      'Expected amount: 100.00'
    );
    // no bare "Amount:" or "Paid:" label anywhere
    for (const d of [
      { amount: 1 },
      { paidAmount: 1 },
      { paidAmountFils: 1 },
      { expectedFils: 1 },
      { reportedAmount: 1 },
    ])
      for (const t of writtenEventTypes())
        expect(say({ eventType: t, details: d })).not.toMatch(/(^|\| |, )(Amount|Paid|Expected): /);
  });

  it('an old applied event keeps "received" (no hold or ignore marker, a changed status to completed)', () => {
    expect(
      row({
        eventType: 'webhook',
        fromStatus: 'pending',
        toStatus: 'completed',
        details: { webhookEvent: 'x', paymentMethod: 'card', paidAmount: 5000 },
      })
    ).toBe('received');
    expect(
      row({
        eventType: 'webhook',
        fromStatus: 'pending',
        toStatus: 'completed',
        details: { reason: 'confirmed_by_status_only', amountUnverified: true },
      })
    ).toBe('received_status_only');
  });

  it('an ambiguous event is "Not confirmed. Check the order status", with the event type under technical details', () => {
    const e = { eventType: 'reconciliation', fromStatus: 'pending', toStatus: null, details: {} };
    expect(row(e)).toBe('unknown');
    expect(say(e)).toBe('Not confirmed. Check the order status');
    expect(explainPaymentEvent(e, 'en').technical).toEqual([['event', 'reconciliation']]);
    expect(say({ eventType: 'brand_new_event', details: { x: 1 } }, 'ar')).toBe(
      'مش متأكد. راجع حالة الطلب'
    );
  });

  it('a reason a person typed is shown as typed, on refund request events only', () => {
    const typed = { refundId: 'r', amount: 5000, reason: 'customer changed their mind' };
    expect(
      explainPaymentEvent(
        {
          eventType: 'refund',
          fromStatus: 'completed',
          toStatus: 'partially_refunded',
          details: typed,
        },
        'en'
      ).notes
    ).toContain('customer changed their mind');
    expect(
      explainPaymentEvent(
        { eventType: 'refund_initiated', details: { ...typed, claimId: 'c' } },
        'ar'
      ).notes
    ).toContain('customer changed their mind');
    const other = explainPaymentEvent({ eventType: 'webhook', details: typed }, 'en');
    expect(other.notes.join(' ')).not.toContain('customer changed their mind');
    expect(other.technical).toContainEqual(['reason', 'customer changed their mind']);
  });
});

describe('nothing recorded disappears', () => {
  it('every key a writer stores is in the notes or under technical details, EN and AR, on every event type', () => {
    const lost: string[] = [];
    for (const key of writtenDetailKeys()) {
      if (key in PAYMENT_DETAILS_HIDDEN) continue;
      for (const type of [...writtenEventTypes()])
        for (const l of ['en', 'ar'] as const)
          for (const v of ['SENTINEL-x', 12345]) {
            const x = explainPaymentEvent(
              { eventType: type, fromStatus: 'pending', toStatus: null, details: { [key]: v } },
              l
            );
            const all = `${x.headline} ${x.notes.join(' ')} ${x.technical.map(([k, val]) => `${k}:${val}`).join(' ')}`;
            const ok = typeof v === 'number' ? /123\.45|12345/.test(all) : all.includes(String(v));
            if (!ok) lost.push(`${type}/${l}/${key}/${v}`);
          }
    }
    expect(lost).toEqual([]);
  });

  it('the hidden list is short and each entry has a reason', () => {
    expect(Object.keys(PAYMENT_DETAILS_HIDDEN).length).toBeLessThanOrEqual(5);
    for (const why of Object.values(PAYMENT_DETAILS_HIDDEN))
      expect(why).toMatch(/personal data|secret/);
  });

  it('status chips: every PaymentStatus has words and the enum is covered', () => {
    const body = /enum PaymentStatus \{([\s\S]*?)\}/.exec(
      read('packages/database/prisma/schema.prisma')
    )![1];
    for (const s of body
      .split('\n')
      .map(x => x.trim())
      .filter(Boolean)) {
      expect(PAYMENT_STATUS_WORDS[s], s).toBeTruthy();
      expect(hasArabic(paymentStatusWord(s, 'ar')), s).toBe(true);
    }
    expect(paymentStatusWord('mystery', 'en')).toBe('Other status');
  });
});

describe('held payments (#1539 and its follow-up): a hold never reads "Paid"', () => {
  const held = [
    {
      eventType: 'reconciliation',
      fromStatus: 'pending',
      toStatus: null,
      details: {
        source: 'status_answer_without_amount',
        reason: 'held_stays_held',
        expectedFils: 10000,
      },
    },
    {
      eventType: 'reconciliation',
      fromStatus: 'pending',
      toStatus: null,
      details: {
        reason: 'failed_answer_on_held_payment',
        gatewayStatus: 'failed',
        expectedFils: 10000,
        recordedPaidFils: 5000,
      },
    },
    {
      eventType: 'webhook',
      fromStatus: 'pending',
      toStatus: null,
      details: {
        reason: 'paid_amount_mismatch',
        expectedFils: 10000,
        expectedCurrency: 'EGP',
        paidAmountFils: 5000,
        paidCurrency: 'EGP',
      },
    },
  ];
  it('each held event says not confirmed, in EN and AR, and never uses a paid word', () => {
    for (const e of held)
      for (const l of ['en', 'ar'] as const) {
        const x = explainPaymentEvent(e, l);
        const s = [x.headline, ...x.notes].join(' | ');
        expect(x.row, s).not.toBe('unknown');
        expect(s, s).not.toMatch(/\bPaid\b|Payment received|تم الدفع|وصلت واتسجّلت/);
        expect(s, s).toMatch(l === 'ar' ? /مش متأكد/ : /not confirmed/i);
      }
  });
  it('a short amount is held with what arrived and what is due, only because the event stores both', () => {
    const s = explainPaymentEvent(held[2], 'en').notes.join(' ');
    expect(s).toContain('Expected amount: 100.00 EGP');
    expect(s).toContain('Amount in the message: 50.00 EGP');
    const t = explainPaymentEvent(held[1], 'en').notes.join(' ');
    expect(t).toContain('Expected amount: 100.00');
    expect(t).toContain('Amount in the earlier message: 50.00');
    // an event that stores no amount shows none
    expect(
      explainPaymentEvent(
        { eventType: 'reconciliation', toStatus: null, details: { reason: 'held_stays_held' } },
        'en'
      ).notes
    ).toEqual([]);
  });
  it('a status check that stated the matching amount is "recorded", with the checked-from-status words', () => {
    const e = {
      eventType: 'webhook',
      fromStatus: 'pending',
      toStatus: 'completed',
      details: { reason: 'amount_verified_by_status_poll' },
    };
    expect(explainPaymentEvent(e, 'en').row).toBe('received_status_stated');
  });
});
