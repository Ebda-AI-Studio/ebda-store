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
  PAYMENT_EVENT_ROW_PROOF,
  PAYMENT_STATUS_WORDS,
  classifyPaymentEvent,
  explainPaymentEvent,
  paymentEventTone,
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

// the shapes a probe fills in so an event type is judged on a real-looking record, not an empty one
const SHAPES: Array<Record<string, unknown>> = [
  {},
  { isFullRefund: true },
  { isFullRefund: false },
  { claimed: { kind: 'payment' }, confirmed: { kind: 'payment' } },
  { claimed: { kind: 'payment' }, confirmed: { kind: 'refund' } },
  { refundedMinor: 1, refundedTotalMinor: 1, lateCaptureMinor: 2 },
];

describe('every event the writers produce has a row (the exact row is asserted in the workerd test)', () => {
  it('every event type reaches a row other than "unknown" for some stored shape', () => {
    const noRow = [...writtenEventTypes()].filter(
      t =>
        !SHAPES.some(extra =>
          [null, ...STATUSES].some(to =>
            [undefined, ...writtenReasons()].some(
              r =>
                row({
                  eventType: t,
                  fromStatus: 'pending',
                  toStatus: to,
                  details: { ...extra, ...(r ? { reason: r } : {}) },
                }) !== 'unknown'
            )
          )
        )
    );
    expect(noRow).toEqual([]);
  });

  it('every reason a writer stores is worded on some event type, as a row or as a note', () => {
    const types = [...writtenEventTypes()];
    const missing = [...writtenReasons()].filter(
      r =>
        !types.some(
          t =>
            SHAPES.some(extra =>
              [null, ...STATUSES].some(
                to =>
                  row({
                    eventType: t,
                    fromStatus: 'pending',
                    toStatus: to,
                    details: {
                      ...extra,
                      reason: r,
                      heldUnaccountedRefund: true,
                      flavour: 'refund',
                      refundStatus: 'completed',
                    },
                  }) !== 'unknown'
              )
            ) ||
            !explainPaymentEvent({ eventType: t, details: { reason: r } }, 'en').technical.some(
              ([k]) => k === 'reason'
            )
        )
    );
    expect(missing).toEqual([]);
  });

  it('every ignored marker has a row', () => {
    for (const ig of writtenIgnored())
      expect(row({ eventType: 'webhook', details: { ignored: ig } }), ig).not.toBe('unknown');
  });

  it('every row has English and Arabic sentences, no Arabic sentence carries English, and "unknown" exists', () => {
    for (const [k, w] of Object.entries(PAYMENT_EVENT_ROWS)) {
      expect(w.en.trim(), k).not.toBe('');
      expect(hasArabic(w.ar), k).toBe(true);
      expect(latin(w.ar), `${k}: ${w.ar}`).toBe(false);
    }
    expect(Object.keys(PAYMENT_EVENT_ROWS)).toContain('unknown');
  });

  it('every row is marked driven (names its scenario) or careful (names why), and the table has no row the words lack', () => {
    expect(Object.keys(PAYMENT_EVENT_ROW_PROOF).sort()).toEqual(
      Object.keys(PAYMENT_EVENT_ROWS).sort()
    );
    const workerd = read('apps/api/workers-do/payment-event-words-1217.test.ts');
    for (const [row, p] of Object.entries(PAYMENT_EVENT_ROW_PROOF)) {
      if (p.mode === 'driven') expect(workerd, `${row}: no such scenario`).toContain(p.test);
      else expect(p.why.length, `${row} needs a reason`).toBeGreaterThan(10);
    }
  });

  // a careful row repeats only what the event stores: no who, where, match, full or partial claim, no success
  const CLAIMS_EN =
    /\b(paid|refunded|refunds? (is|are) |matches|matched|full|fully|partly|partial|outside|by hand|accepted|store recorded|the store recorded|the store (checked|confirmed|rejected))\b/i;
  const CLAIMS_AR =
    /بالكامل|جزئي|جزء من|اترجّع|اترجّعت|مرجّع|برّه|بإيدك|مدفوع|اتدفع|مطابق|طابق|بيطابق|قبلت|المتجر (راجع|أكّد|رفض)/;
  it('careful rows: neutral or warning tone, no chip, and none of the claim words in English or Arabic', () => {
    for (const [row, p] of Object.entries(PAYMENT_EVENT_ROW_PROOF)) {
      if (p.mode !== 'careful') continue;
      expect(paymentEventTone(row), `${row} tone`).not.toBe('success');
      for (const l of ['en', 'ar'] as const) {
        const text = PAYMENT_EVENT_ROWS[row][l];
        expect(text, `${row} ${l}`).not.toMatch(l === 'en' ? CLAIMS_EN : CLAIMS_AR);
      }
    }
  });
});

/** Old event shapes (stored before this change, or by writers a workerd scenario cannot drive): hand-made, each against ONE row. */
const OLD: Array<{ name: string; e: Parameters<typeof classifyPaymentEvent>[0]; row: string }> = [
  {
    name: 'an old applied event (no markers, a changed status to completed)',
    e: {
      eventType: 'webhook',
      fromStatus: 'pending',
      toStatus: 'completed',
      details: { paidAmount: 5000 },
    },
    row: 'received',
  },
  {
    name: 'an old status-only event',
    e: {
      eventType: 'webhook',
      fromStatus: 'pending',
      toStatus: 'completed',
      details: { reason: 'confirmed_by_status_only', amountUnverified: true },
    },
    row: 'received_status_only',
  },
  {
    name: 'a status check that stated the matching amount, moving the payment',
    e: {
      eventType: 'webhook',
      fromStatus: 'pending',
      toStatus: 'completed',
      details: { reason: 'amount_verified_by_status_poll' },
    },
    row: 'received_status_stated',
  },
  {
    name: 'a held status check (#1539)',
    e: {
      eventType: 'reconciliation',
      fromStatus: 'pending',
      toStatus: null,
      details: {
        source: 'status_answer_without_amount',
        reason: 'held_stays_held',
        expectedFils: 10000,
      },
    },
    row: 'held_stays_held',
  },
  {
    name: 'a failed check on a held payment (#1539 follow-up)',
    e: {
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
    row: 'held_failed_check',
  },
  {
    name: 'an unmatched refund notice on a fully refunded payment (completed, no `to`)',
    e: {
      eventType: 'webhook',
      fromStatus: 'refunded',
      toStatus: null,
      details: {
        flavour: 'refund',
        refundStatus: 'completed',
        reportedAmount: 100,
        absorbedClaimId: null,
      },
    },
    row: 'refund_notice_recorded',
  },
  {
    name: 'a refund notice held for its source',
    e: {
      eventType: 'webhook',
      fromStatus: 'completed',
      toStatus: 'partially_refunded',
      details: {
        flavour: 'refund',
        refundStatus: 'completed',
        reportedAmount: 100,
        heldUnaccountedRefund: true,
        reason: 'refund_provenance_unknown',
      },
    },
    row: 'refund_notice_held_source',
  },
  {
    name: 'a refund made through the provider with a typed reason',
    e: {
      eventType: 'refund',
      fromStatus: 'completed',
      toStatus: 'partially_refunded',
      details: {
        refundId: 'r',
        amount: 5000,
        reason: 'customer changed their mind',
        initiatedBy: 'store_admin',
      },
    },
    row: 'refund_recorded_partial',
  },
  {
    name: 'an old refund request with no size marker',
    e: {
      eventType: 'refund_initiated',
      fromStatus: 'completed',
      toStatus: 'refunded',
      details: { claimId: 'c', amount: 5000 },
    },
    row: 'refund_requested',
  },
  {
    name: 'a refund check by the store (provider says completed)',
    e: {
      eventType: 'reconciliation',
      fromStatus: 'completed',
      toStatus: null,
      details: {
        reason: 'manual_refund_status_refresh',
        providerStatus: 'completed',
        refundId: 'r',
      },
    },
    row: 'refund_checked',
  },
  {
    name: 'the sweep: a captured payment on a cancelled order',
    e: {
      eventType: 'reconciliation',
      fromStatus: 'completed',
      toStatus: null,
      details: { reason: 'completed_payment_on_cancelled_order' },
    },
    row: 'captured_on_cancelled_order',
  },
  {
    name: 'a refund past the charge',
    e: {
      eventType: 'refund_exceeds_charge',
      fromStatus: null,
      toStatus: null,
      details: {
        refundId: 'r',
        eventMinor: 3000,
        settledMinor: 4000,
        chargedMinor: 3000,
        overMinor: 1000,
      },
    },
    row: 'refund_over',
  },
  {
    name: 'an event nobody can read (no `to`, no reason, no marker)',
    e: { eventType: 'reconciliation', fromStatus: 'pending', toStatus: null, details: {} },
    row: 'unknown',
  },
  {
    name: 'an event type nothing knows',
    e: { eventType: 'brand_new_event', details: { x: 1 } },
    row: 'unknown',
  },
  {
    name: 'a provider payment on an order the auto-cancel job closed',
    e: {
      eventType: 'reconciliation',
      fromStatus: null,
      toStatus: null,
      details: { reason: 'provider_paid_on_terminal_order' },
    },
    row: 'paid_on_closed_order',
  },
  {
    name: 'a pending answer on a held payment (#1548): still held, never applied',
    e: {
      eventType: 'reconciliation',
      fromStatus: 'pending',
      toStatus: null,
      details: {
        reason: 'pending_answer_on_held_payment',
        gatewayStatus: 'pending',
        expectedFils: 10000,
        recordedPaidFils: 5000,
      },
    },
    row: 'held_pending_check',
  },
  {
    name: 'the auto-cancel sweep releases a held payment the provider reports as given back (#1548)',
    e: {
      eventType: 'reconciliation',
      fromStatus: null,
      toStatus: null,
      details: {
        reason: 'held_payment_refunded_released',
        source: 'auto_cancel_sweep',
        providerStatus: 'refunded',
        refundedAmount: 5000,
        recordedPaidAmount: 5000,
      },
    },
    row: 'held_refund_released',
  },
  {
    name: 'a person confirms a refund matched by amount only (#1367)',
    e: {
      eventType: 'refund_reconciled',
      fromStatus: null,
      toStatus: null,
      details: { claimId: 'c', reason: 'match_confirmed', refundId: 'r' },
    },
    row: 'refund_match_confirmed',
  },
];

describe('old event shapes: each against one row', () => {
  for (const o of OLD)
    it(o.name, () => {
      expect(row(o.e)).toBe(o.row);
    });
});

const say = (e: Parameters<typeof explainPaymentEvent>[0], l: 'en' | 'ar' = 'en') => {
  const x = explainPaymentEvent(e, l);
  return [x.headline, ...x.notes].join(' | ');
};
/** Words that claim the money moved or arrived, EN and AR */
const SUCCESS_WORDS =
  /\bPaid\b|Payment received|Refund recorded|Refunded\b|fully refunded|تم الدفع|وصلت واتسجّلت|الاسترداد اتسجّل|اترجّع(?!ت قبل)|مرجّعة بالكامل/;

describe('a held, declined, pending or unmatched event never reads as success (EN and AR, tone included)', () => {
  const never: Array<[string, Parameters<typeof explainPaymentEvent>[0]]> = [
    [
      'short',
      {
        eventType: 'reconciliation',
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
    ],
    [
      'no amount',
      {
        eventType: 'reconciliation',
        fromStatus: 'pending',
        toStatus: null,
        details: { reason: 'paid_amount_missing', expectedFils: 10000, paidAmountFils: null },
      },
    ],
    [
      'other currency',
      {
        eventType: 'reconciliation',
        fromStatus: 'pending',
        toStatus: null,
        details: { reason: 'paid_currency_mismatch' },
      },
    ],
    [
      'late payment',
      {
        eventType: 'reconciliation',
        fromStatus: 'cancelled',
        toStatus: null,
        details: { reason: 'late_capture_after_cash', paidAmountFils: 5000, paidCurrency: 'USD' },
      },
    ],
    ['held status check', OLD[3].e],
    ['failed check on a held payment', OLD[4].e],
    [
      'declined with a paid amount',
      {
        eventType: 'webhook',
        fromStatus: 'pending',
        toStatus: 'failed',
        details: { paidAmount: 10000, paidCurrency: 'EGP' },
      },
    ],
    [
      'refund held, open claim',
      {
        eventType: 'webhook',
        fromStatus: 'completed',
        toStatus: 'partially_refunded',
        details: {
          flavour: 'refund',
          refundStatus: 'completed',
          reportedAmount: 100,
          heldUnaccountedRefund: true,
          reason: 'open_claim_id_unverified',
        },
      },
    ],
    [
      'refund held, no amount',
      {
        eventType: 'webhook',
        fromStatus: 'completed',
        toStatus: 'partially_refunded',
        details: {
          flavour: 'refund',
          refundStatus: 'completed',
          reportedAmount: null,
          heldUnaccountedRefund: true,
          reason: 'refund_amount_not_reported',
        },
      },
    ],
    ['refund held, source', OLD[6].e],
    [
      'refund matched to ours',
      {
        eventType: 'webhook',
        fromStatus: 'partially_refunded',
        toStatus: 'partially_refunded',
        details: {
          flavour: 'refund',
          refundStatus: 'completed',
          reportedAmount: 100,
          absorbedClaimId: 'c',
        },
      },
    ],
    [
      'refund pending',
      {
        eventType: 'webhook',
        fromStatus: 'completed',
        toStatus: null,
        details: { flavour: 'refund', refundStatus: 'pending', reportedAmount: 100 },
      },
    ],
    [
      'refund failed',
      {
        eventType: 'webhook',
        fromStatus: 'completed',
        toStatus: null,
        details: { flavour: 'refund', refundStatus: 'failed', reportedAmount: 100 },
      },
    ],
    [
      'refund requested',
      {
        eventType: 'refund_initiated',
        fromStatus: 'completed',
        toStatus: 'refunded',
        details: { amount: 100, isFullRefund: true },
      },
    ],
    [
      'refund accepted',
      {
        eventType: 'refund_completed',
        toStatus: 'refunded',
        details: { claimId: 'c', refundId: 'r' },
      },
    ],
    [
      'refund failed by us',
      {
        eventType: 'refund_failed',
        fromStatus: 'refunded',
        toStatus: 'completed',
        details: { claimId: 'c', reason: 'provider_rejected' },
      },
    ],
    [
      'late refund without an amount',
      {
        eventType: 'late_capture_refunded',
        details: { refundedMinor: 0, refundedTotalMinor: 100, lateCaptureMinor: 100 },
      },
    ],
    ['an event nobody can read', OLD[12].e],
  ];
  it('no success word, no success tone', () => {
    for (const [name, e] of never)
      for (const l of ['en', 'ar'] as const) {
        const x = explainPaymentEvent(e, l);
        const s = [x.headline, ...x.notes].join(' | ');
        expect(s, `${name} ${l}`).not.toMatch(SUCCESS_WORDS);
        expect(x.tone, `${name} ${l}: ${s}`).not.toBe('success');
      }
  });
  it('and the held ones say "not confirmed" / "not booked", in the open', () => {
    for (const [name, e] of never.filter(([n]) => /short|no amount|currency|held|source/.test(n)))
      expect(say(e), name).toMatch(/Not confirmed|Not booked|Still not confirmed/);
  });
});

describe('what the sentence says is true of what the event stored', () => {
  it('"Paid" and "Refunded" come only from a proven movement: the status chip shows only then', () => {
    // a refund request is stored completed -> refunded, but nothing was refunded yet: no chip
    expect(
      explainPaymentEvent(
        {
          eventType: 'refund_initiated',
          fromStatus: 'completed',
          toStatus: 'refunded',
          details: { isFullRefund: true },
        },
        'en'
      ).chip
    ).toBeNull();
    expect(
      explainPaymentEvent(
        { eventType: 'refund_completed', toStatus: 'refunded', details: {} },
        'en'
      ).chip
    ).toBeNull();
    // a held notice that carries a `to`: no chip
    expect(explainPaymentEvent(never0(), 'en').chip).toBeNull();
    // an applied payment: the chip is the movement
    expect(explainPaymentEvent(OLD[0].e, 'en').chip).toEqual({ from: 'pending', to: 'completed' });
    // equality: no chip
    expect(
      explainPaymentEvent(
        {
          eventType: 'webhook',
          fromStatus: 'completed',
          toStatus: 'completed',
          details: { reason: 'amount_verified_by_webhook' },
        },
        'en'
      ).chip
    ).toBeNull();
  });

  it('a partial or amount-less refund never reads as a full one', () => {
    const partial = {
      eventType: 'webhook',
      fromStatus: 'completed',
      toStatus: 'partially_refunded',
      details: {
        flavour: 'refund',
        refundStatus: 'completed',
        reportedAmount: 100,
        absorbedClaimId: null,
      },
    };
    expect(say(partial)).toMatch(/partly refunded/);
    expect(say(partial)).not.toMatch(/fully refunded/);
    expect(say(partial, 'ar')).not.toMatch(/بالكامل/);
    for (const d of [
      { refundedMinor: 1000, refundedTotalMinor: 1000, lateCaptureMinor: 3000 },
      { refundedMinor: 0, refundedTotalMinor: 3000, lateCaptureMinor: 3000 },
    ])
      for (const l of ['en', 'ar'] as const)
        expect(say({ eventType: 'late_capture_refunded', details: d }, l)).not.toMatch(
          /in full|بالكامل/
        );
    expect(
      say({
        eventType: 'late_capture_refunded',
        details: { refundedMinor: 2000, refundedTotalMinor: 3000, lateCaptureMinor: 3000 },
      })
    ).toMatch(/in full/);
    expect(
      say({ eventType: 'refund_initiated', details: { isFullRefund: false, amount: 100 } })
    ).toMatch(/^Partial refund requested/);
  });

  it('a known reason code is never printed as text a person typed; a typed reason is, on refund requests only', () => {
    const insta = explainPaymentEvent(
      {
        eventType: 'refund',
        fromStatus: 'completed',
        toStatus: 'partially_refunded',
        details: { reason: 'merchant_recorded_instapay_refund', amountMinor: 1000, reference: 'X' },
      },
      'ar'
    );
    expect([insta.headline, ...insta.notes].join(' ')).not.toMatch(
      /merchant_recorded|[A-Za-z]{4,}_[a-z]+/
    );
    expect(insta.notes.join(' ')).toContain('المبلغ اللي اتبعت');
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
    ).toContain('Reason: customer changed their mind');
    expect(
      explainPaymentEvent(
        { eventType: 'refund_initiated', details: { ...typed, claimId: 'c', isFullRefund: false } },
        'ar'
      ).notes
    ).toContain('السبب: customer changed their mind');
    const other = explainPaymentEvent(
      { eventType: 'webhook', fromStatus: 'pending', toStatus: 'completed', details: typed },
      'en'
    );
    expect(other.notes.join(' ')).not.toContain('customer changed their mind');
    expect(other.technical).toContainEqual(['reason', 'customer changed their mind']);
  });

  it('a held or refused event shows its reason in the open, not only in the technical block', () => {
    expect(say({ eventType: 'refund_failed', details: { reason: 'provider_rejected' } })).toContain(
      'The provider refused the request'
    );
    expect(say({ eventType: 'refund_failed', details: { reason: 'some_new_code' } })).toContain(
      'Reason code: some_new_code'
    );
    expect(
      say({ eventType: 'refund_reconcile_review', details: { reason: 'refund_journal_clamped' } })
    ).toContain('could not be booked');
    expect(say(never0())).toMatch(
      /Not booked: the provider reports a completed refund under an id we do not know/
    );
  });

  it('amounts name their kind and currency in the sentence', () => {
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
    expect(s).toContain('Expected amount: EGP 100.00');
    expect(s).toContain('Amount reported: USD 50.00');
    expect(
      say({ eventType: 'refund_initiated', details: { isFullRefund: false, amount: 7500 } })
    ).toContain('Amount requested: EGP 75.00');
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

  it('an amount is "in the message" only when the message stated it; money reads in the language format', () => {
    // a status check that stated no amount stores OUR amount
    const ours = {
      eventType: 'webhook',
      fromStatus: 'pending',
      toStatus: 'completed',
      details: { reason: 'confirmed_by_status_only', amountUnverified: true, paidAmount: 3000 },
    };
    expect(say(ours, 'en')).toContain('Amount due: EGP 30.00');
    expect(say(ours, 'en')).not.toMatch(/in the message/);
    expect(say(ours, 'ar')).toContain('المبلغ المطلوب: 30.00 ج.م');
    expect(say(ours, 'ar')).not.toMatch(/في الرسالة/);
    // a late refund notice without an amount stores 0: the 0 is not shown
    const none = {
      eventType: 'late_capture_refunded',
      details: { refundedMinor: 0, refundedTotalMinor: 3000, lateCaptureMinor: 3000 },
    };
    expect(say(none, 'en')).not.toMatch(/Refund amount in this notice|EGP 0\.00/);
    expect(say(none, 'ar')).not.toMatch(/مبلغ الاسترداد في الإشعار|(^|[^0-9])0\.00/);
  });

  it('second review: a settled request, store credit, Kashier checks, status answers and amount labels', () => {
    // a card refund request settled another way (the stored shape of a return completed as store credit)
    const settled = {
      eventType: 'refund_reconciled',
      details: {
        reason: 'reconciled_by_merchant',
        claimId: 'c1',
        amount: 1000,
        refundKey: 'return:r1',
        refundMethod: 'store_credit',
        reconciledBy: 'u1',
      },
    };
    expect(classifyPaymentEvent(settled)).toBe('refund_request_settled');
    expect(paymentEventTone('refund_request_settled')).toBe('neutral');
    expect(say(settled, 'en')).toContain('An open refund request was settled another way');
    expect(say(settled, 'en')).toContain('Method: Store credit');
    expect(say(settled, 'en')).toContain('Amount of the request: EGP 10.00');
    expect(say(settled, 'ar')).toContain('الطريقة: رصيد في المتجر');
    expect(say(settled, 'en')).not.toMatch(/outside|Amount recorded/);
    // a manual refund follows its stored method: store credit is never "outside the platform"
    const manual = {
      eventType: 'status_change',
      fromStatus: 'completed',
      toStatus: 'refunded',
      details: { reason: 'manual_refund_recorded', method: 'store_credit', amountMinor: 500 },
    };
    expect(say(manual, 'en')).toContain('Method: Store credit');
    expect(say(manual, 'en')).not.toMatch(/outside/);
    // Kashier checks: one sentence, no "matches", no "message said X but the record says X"
    const same = {
      eventType: 'webhook_corrected',
      details: {
        claimed: { kind: 'payment', status: 'processing' },
        confirmed: { kind: 'payment', status: 'PENDING' },
      },
    };
    expect(say(same, 'en')).toBe(
      "Checked with the provider's own record, which gives: payment, pending"
    );
    const diff = {
      eventType: 'webhook_corrected',
      details: {
        claimed: { kind: 'payment', status: 'completed' },
        confirmed: { kind: 'payment', status: 'FAILURE' },
      },
    };
    // Arabic lists use «،», and a reason a person typed is labelled, never bare
    expect(say(same, 'ar')).toContain('دفعة، معلّقة');
    expect(say(same, 'ar')).not.toContain('دفعة, ');
    const typed = {
      eventType: 'refund',
      fromStatus: 'completed',
      toStatus: 'refunded',
      details: { amount: 3000, reason: 'item arrived broken' },
    };
    expect(say(typed, 'en')).toContain('Reason: item arrived broken');
    expect(say(typed, 'ar')).toContain('السبب: item arrived broken');
    expect(say(diff, 'en')).toContain('which gives: payment, failed. The notice said: completed');
    // a status check is never a "message" anywhere
    for (const [row, w] of Object.entries(PAYMENT_EVENT_ROWS))
      expect(`${w.en} ${w.ar}`, row).not.toMatch(/\bmessage\b|رسالة|الرسالة/i);
    // amount labels follow what the event stores
    expect(
      say(
        {
          eventType: 'reconciliation',
          details: { reason: 'provider_paid_on_terminal_order', amount: 3000 },
        },
        'en'
      )
    ).toContain('Expected amount: EGP 30.00');
    expect(
      say(
        {
          eventType: 'refund_over_reconciled',
          details: { refundedMinor: 4000, chargedMinor: 3000, overMinor: 1000 },
        },
        'en'
      )
    ).toContain('Total refunded: EGP 40.00');
  });

  it('an unknown event is neutral, with its technical details open', () => {
    const x = explainPaymentEvent(OLD[12].e, 'en');
    expect(x.headline).toBe('Not confirmed. Check the order status');
    expect(x.tone).toBe('neutral');
    expect(x.technicalOpen).toBe(true);
    expect(x.technical).toEqual([['event', 'reconciliation']]);
    expect(explainPaymentEvent(OLD[0].e, 'en').technicalOpen).toBe(false);
    expect(say(OLD[13].e, 'ar')).toBe('الدفعة لسه مش مؤكدة. راجع حالة الطلب');
  });

  it('the rule order: a marker beats the status movement, and the more careful sentence wins', () => {
    // a held refund notice that moved the stored status is still held
    expect(
      row({
        eventType: 'webhook',
        fromStatus: 'completed',
        toStatus: 'refunded',
        details: {
          flavour: 'refund',
          refundStatus: 'completed',
          heldUnaccountedRefund: true,
          reason: 'open_claim_id_unverified',
        },
      })
    ).toBe('refund_notice_held_open_claim');
    // a hold marker beats an absorbed one
    expect(
      row({
        eventType: 'webhook',
        fromStatus: 'completed',
        toStatus: 'partially_refunded',
        details: {
          flavour: 'refund',
          refundStatus: 'completed',
          heldUnaccountedRefund: true,
          absorbedClaimId: 'c',
          reason: 'refund_amount_not_reported',
        },
      })
    ).toBe('refund_notice_held_amount');
    // an ignored marker beats a changed status
    expect(
      row({
        eventType: 'webhook',
        fromStatus: 'cancelled',
        toStatus: 'completed',
        details: { ignored: 'closed_by_cash_switch' },
      })
    ).toBe('ignored_cash_switch');
    // a reason beats equality
    expect(
      row({
        eventType: 'webhook',
        fromStatus: 'completed',
        toStatus: 'completed',
        details: { reason: 'amount_verified_by_webhook' },
      })
    ).toBe('amount_verified');
    // from / to alone on a refund with no marker is not "booked": an unreadable stored status is unknown
    expect(
      row({
        eventType: 'webhook',
        fromStatus: 'completed',
        toStatus: 'disputed',
        details: { flavour: 'refund', refundStatus: 'completed' },
      })
    ).toBe('unknown');
  });
});
function never0() {
  return {
    eventType: 'webhook',
    fromStatus: 'partially_refunded',
    toStatus: 'partially_refunded',
    details: {
      flavour: 'refund',
      refundStatus: 'completed',
      reportedAmount: 1000,
      absorbedClaimId: null,
      heldUnaccountedRefund: true,
      reason: 'open_claim_id_unverified',
    },
  };
}

describe('nothing recorded disappears', () => {
  it('every key a writer stores is in the notes, the headline or the technical details, EN and AR, on every event type', () => {
    const lost: string[] = [];
    const known = new Set([
      'reason',
      'ignored',
      'flavour',
      'refundStatus',
      'heldUnaccountedRefund',
      'absorbedClaimId',
      'claimed',
      'confirmed',
      'source',
      'providerStatus',
      'currency',
    ]);
    for (const key of writtenDetailKeys()) {
      if (key in PAYMENT_DETAILS_HIDDEN || known.has(key)) continue;
      for (const type of writtenEventTypes())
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
