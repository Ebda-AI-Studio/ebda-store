/**
 * Every event that can reach a merchant's order or return timeline has Arabic and English words (guard).
 *
 * The timeline routes send every audit row filed on the order or the return, plus an event per order status. A kind with no
 * label printed its raw name ("return created by merchant") or, worse, a vague "Order update" for a money event. The words live
 * ONCE, in `@ebda/shared` (ORDER_EVENT_LABELS, RETURN_EVENT_LABELS), and the pages read them. This guard collects every action the
 * API writes with `resourceType: 'order'` or `'return'`, whatever its name (no `order.` prefix needed: `shipment.booked`, hyphens:
 * `order.invoice.email-queued`, both branches of a ternary), and fails when one has no label.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ORDER_EVENT_LABELS,
  RETURN_EVENT_LABELS,
  orderEventLabel,
  returnEventLabel,
} from '../../packages/shared/src/order-event-labels';
import { VALID_ORDER_TRANSITIONS } from '../../apps/api/src/services/order-status-machine';

const ROOT = path.resolve(__dirname, '../..');

function sources(dir: string, out: string[] = []): string[] {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) sources(p, out);
    else if (/\.tsx?$/.test(f.name) && !/\.(test|spec)\.tsx?$/.test(f.name)) out.push(p);
  }
  return out;
}

/** The string literals of the expression that follows an `action:` at `from` (a ternary may span lines starting `?` / `:`). */
function literalsOfAction(lines: string[], from: number): string[] {
  const out: string[] = [];
  const grab = (s: string) => {
    for (const m of s.matchAll(/'([a-z][a-z0-9_.-]*)'/g)) if (m[1].includes('.')) out.push(m[1]);
  };
  const first = lines[from].slice(lines[from].indexOf('action:') + 'action:'.length);
  grab(first);
  for (let i = from + 1; i < lines.length && /^\s*[?:]/.test(lines[i]); i++) grab(lines[i]);
  return out;
}

/** Every action the API writes on a resource of this type, with the file that writes it. */
function writtenActions(resourceType: 'order' | 'return'): Map<string, string> {
  const found = new Map<string, string>();
  const marker = `resourceType: '${resourceType}'`;
  for (const file of sources(path.join(ROOT, 'apps/api/src'))) {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes(marker)) continue;
    const lines = text.split('\n');
    const rel = path.relative(ROOT, file);
    lines.forEach((line, i) => {
      if (!line.includes(marker)) return;
      // the nearest `action:` on this line or just before it, else just after (the object may list it last)
      let at = -1;
      if (line.includes('action:') && line.indexOf('action:') < line.indexOf(marker)) at = i;
      for (let j = i - 1; at < 0 && j >= Math.max(0, i - 12); j--)
        if (/\baction:/.test(lines[j])) at = j;
      for (let j = i + 1; at < 0 && j <= Math.min(lines.length - 1, i + 12); j++)
        if (/\baction:/.test(lines[j])) at = j;
      if (at >= 0) for (const a of literalsOfAction(lines, at)) found.set(a, rel);
    });
    // actions kept in a named constant (`COUPON_OVERRIDE_AUDIT_ACTION = 'order.coupon_override'`)
    if (resourceType === 'order')
      for (const m of text.matchAll(/_AUDIT_ACTION\s*=\s*'([a-z][a-z0-9_.-]*)'/g))
        found.set(m[1], rel);
  }
  return found;
}

const hasArabic = (s: string) => /[؀-ۿ]/.test(s);
const lacksWords = (table: Record<string, { en: string; ar: string }>, k: string) => {
  const l = table[k];
  return !l || !l.en.trim() || !hasArabic(l.ar);
};

describe('order timeline event labels', () => {
  it('finds the audit actions (the scan itself works)', () => {
    const actions = writtenActions('order');
    expect(actions.size).toBeGreaterThan(25);
    for (const must of [
      'order.refund_via_provider',
      'order.shipping_override',
      'order.instapay_refund_recorded', // second branch of a ternary
      'order.instapay_refund_replayed', // first branch
      'order.instapay_confirm_repeated',
      'order.invoice.email-queued', // hyphen
      'shipment.booked', // no order. prefix
      'eta.receipt_retried',
    ])
      expect([...actions.keys()], must).toContain(must);
  });

  it('every action filed on an order has an English and an Arabic label', () => {
    const missing = [...writtenActions('order')].filter(([k]) => lacksWords(ORDER_EVENT_LABELS, k));
    expect(missing.map(([k, f]) => `${k} (written in ${f})`)).toEqual([]);
  });

  it('every order status has a label (the status events)', () => {
    const missing = Object.keys(VALID_ORDER_TRANSITIONS).filter(s =>
      lacksWords(ORDER_EVENT_LABELS, `order.${s}`)
    );
    expect(missing).toEqual([]);
  });

  it('a completed return on the order timeline has its own words, not "Order update" (row 4149)', () => {
    for (const l of ['en', 'ar'] as const)
      expect(orderEventLabel('return.completed', l)).toBe(returnEventLabel('return.completed', l));
    // it also closes exchanges and returns not paid out yet, so it claims no refund
    expect(orderEventLabel('return.completed', 'en')).toBe('Return completed');
    expect(orderEventLabel('return.exchange_completed', 'ar')).toBe('الاستبدال اكتمل');
  });

  it('an unknown kind is worded neutrally, never as its raw name', () => {
    expect(orderEventLabel('order.brand_new_thing', 'en')).toBe('Order update');
    expect(orderEventLabel('order.brand_new_thing', 'ar')).toBe('تحديث على الطلب');
    expect(orderEventLabel('order.shipped', 'ar')).toBe(ORDER_EVENT_LABELS['order.shipped'].ar);
  });

  it('both order timeline pages read the shared words', () => {
    for (const f of [
      'apps/admin/src/components/order-timeline/OrderLifecycleTimeline.tsx',
      'apps/orders/src/app/orders/[orderId]/_components/OrderTimeline.tsx',
    ])
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toContain('orderEventLabel');
  });
});

describe('return timeline event labels', () => {
  it('finds the return actions (the scan itself works)', () => {
    const actions = writtenActions('return');
    for (const must of ['return.created', 'return.created_by_merchant', 'return.tracking_updated'])
      expect([...actions.keys()], must).toContain(must);
  });

  it('every action filed on a return has an English and an Arabic label', () => {
    const missing = [...writtenActions('return')].filter(([k]) =>
      lacksWords(RETURN_EVENT_LABELS, k)
    );
    expect(missing.map(([k, f]) => `${k} (written in ${f})`)).toEqual([]);
  });

  it('a row stored under a name nobody worded reads as a neutral update, never its raw name', () => {
    expect(returnEventLabel('return.created_by_merchant', 'en')).toBe('Return opened by the store');
    expect(returnEventLabel('return.something_new', 'en')).toBe('Return update');
    expect(returnEventLabel('return.something_new', 'ar')).toBe('تحديث على الإرجاع');
  });

  it('the return timeline page reads the shared words', () => {
    const f = 'apps/admin/src/components/return-timeline/ReturnLifecycleTimeline.tsx';
    expect(fs.readFileSync(path.join(ROOT, f), 'utf8')).toContain('returnEventLabel');
  });
});

describe('order status words', () => {
  it('the orders app status table says the same as the shared words (one wording, two readers)', async () => {
    const { MESSAGES } = await import('../../apps/orders/src/i18n/messages');
    const { orderStatusWord } = await import('../../packages/shared/src/order-event-labels');
    for (const s of Object.keys(MESSAGES.en.status)) {
      expect(orderStatusWord(s, 'en'), s).toBe(MESSAGES.en.status[s]);
      expect(orderStatusWord(s, 'ar'), s).toBe(MESSAGES.ar.status[s]);
    }
    for (const s of Object.keys(VALID_ORDER_TRANSITIONS))
      expect(orderStatusWord(s, 'ar'), s).toBeTruthy();
  });
});

describe('Arabic words carry no English', () => {
  const latin = (s: string) => /[A-Za-z]/.test(s);
  it('every Arabic label, status word and shipment kind on the order and return timelines is Arabic only', async () => {
    const { orderStatusWord } = await import('../../packages/shared/src/order-event-labels');
    const statusWords = Object.keys(VALID_ORDER_TRANSITIONS).map(s => orderStatusWord(s, 'ar'));
    const bad = [
      ...Object.entries(ORDER_EVENT_LABELS).map(([k, v]) => [k, v.ar] as const),
      ...Object.entries(RETURN_EVENT_LABELS).map(([k, v]) => [k, v.ar] as const),
      ...statusWords.map(w => ['status', w] as const),
    ].filter(([, ar]) => latin(ar));
    expect(bad).toEqual([]);
  });
});

describe('shipment remarks (the free text the booking writes into a shipment history)', () => {
  it('"Shipment created via manual" has words of its own, in both languages, and names a carrier as the store shows it', async () => {
    const { shipmentRemarkLabel } = await import('../../packages/shared/src/order-event-labels');
    const raw = 'Shipment created via manual';
    expect(shipmentRemarkLabel(raw, 'en')).toBe('The store ships this order itself');
    expect(shipmentRemarkLabel(raw, 'ar')).toBe('المتجر هو اللي بيشحن الطلب بنفسه');
    expect(shipmentRemarkLabel('Shipment created via bosta', 'en')).toBe(
      'Shipment created with Bosta'
    );
    expect(shipmentRemarkLabel('Shipment created via bosta', 'ar')).toBe(
      'تم إنشاء الشحنة مع بوسطة'
    );
  });

  it("every remark the API writes has Arabic words; a carrier's own text is left as it is", async () => {
    const { shipmentRemarkLabel } = await import('../../packages/shared/src/order-event-labels');
    const src = fs.readFileSync(
      path.join(ROOT, 'apps/api/src/services/shipping-carrier.service.ts'),
      'utf8'
    );
    const written = [
      'Shipment created via manual',
      ...[...src.matchAll(/carrierNote\s*=\s*'([^']+)'/g)].map(m => m[1]),
      ...[...src.matchAll(/let carrierNote = '([^']+)'/g)].map(m => m[1]),
      ...[...src.matchAll(/description: '([^']+)'/g)].map(m => m[1]),
    ];
    expect(written.length).toBeGreaterThan(3);
    for (const w of written) {
      expect(hasArabic(shipmentRemarkLabel(w, 'ar')), w).toBe(true);
      expect(/[A-Za-z]{4}/.test(shipmentRemarkLabel(w, 'ar')), w).toBe(false);
    }
    expect(shipmentRemarkLabel('Parcel left the Nasr City hub', 'ar')).toBe(
      'Parcel left the Nasr City hub'
    );
  });

  it('the order timelines and the shipment card word the remark through the shared function', () => {
    for (const f of [
      'apps/admin/src/components/order-timeline/OrderLifecycleTimeline.tsx',
      'apps/orders/src/app/orders/[orderId]/_components/OrderTimeline.tsx',
      'apps/admin/src/app/stores/[id]/orders/[orderId]/_components/ShipmentCard.tsx',
    ])
      // a CALL, not only an import: an unused import must not pass
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toMatch(/shipmentRemarkLabel\(/);
  });
});

describe('English left in Arabic on the order and return screens', () => {
  it('no order or return timeline screen builds its own English "ago" or prints a stored role code', () => {
    const files = [
      'apps/admin/src/components/order-timeline/OrderLifecycleTimeline.tsx',
      'apps/admin/src/components/return-timeline/ReturnLifecycleTimeline.tsx',
      'apps/admin/src/components/payment-events/PaymentEventsTimeline.tsx',
      'apps/orders/src/app/orders/[orderId]/_components/OrderTimeline.tsx',
      'apps/admin/src/app/stores/[id]/orders/[orderId]/_components/ShipmentCard.tsx',
    ];
    for (const f of files) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
      expect(text, `${f}: a hand-built English age`).not.toMatch(/\}[smhd] ago`/);
      expect(text, `${f}: a role code printed as text`).not.toMatch(/actorRole\.replace\(/);
    }
  });

  it('the actor role is worded in Arabic and English, and an unknown role has no words', async () => {
    const { actorRoleWord } = await import('../../packages/shared/src/order-event-labels');
    for (const r of ['store_admin', 'staff', 'super_admin']) {
      expect(hasArabic(actorRoleWord(r, 'ar')!), r).toBe(true);
      expect(/[A-Za-z]/.test(actorRoleWord(r, 'ar')!), r).toBe(false);
      expect(actorRoleWord(r, 'en')).toBeTruthy();
    }
    expect(actorRoleWord('mystery', 'ar')).toBeUndefined();
  });
});
