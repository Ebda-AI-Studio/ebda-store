/**
 * Every event that can reach a merchant's order timeline has Arabic and English words (guard).
 *
 * The timeline route sends every audit row of the order plus an event per status. A kind with no label printed its raw name
 * ("order cod outcome") on the admin and orders pages, in English on an Arabic screen. The words live ONCE, in
 * `@ebda/shared` (ORDER_EVENT_LABELS), and both pages read them. This guard collects the kinds the API can write and fails when a
 * new one has no label, so a new order audit action cannot ship unworded.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ORDER_EVENT_LABELS, orderEventLabel } from '../../packages/shared/src/order-event-labels';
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

/** Every `order.*` audit action the API writes (`action: 'order.x'` and `..._AUDIT_ACTION = 'order.x'`). */
function writtenOrderActions(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of sources(path.join(ROOT, 'apps/api/src'))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const re of [
      /\baction:\s*'(order\.[a-z_.]+)'/g,
      /_AUDIT_ACTION\s*=\s*'(order\.[a-z_.]+)'/g,
    ])
      for (const m of text.matchAll(re)) found.set(m[1], path.relative(ROOT, file));
  }
  return found;
}

const hasArabic = (s: string) => /[؀-ۿ]/.test(s);

describe('order timeline event labels', () => {
  it('finds the audit actions (the scan itself works)', () => {
    const actions = writtenOrderActions();
    expect(actions.size).toBeGreaterThan(15);
    expect(actions.has('order.refund_via_provider')).toBe(true);
    expect(actions.has('order.shipping_override')).toBe(true);
  });

  it('every order audit action has an English and an Arabic label', () => {
    const missing = [...writtenOrderActions()].filter(([k]) => {
      const l = ORDER_EVENT_LABELS[k];
      return !l || !l.en.trim() || !hasArabic(l.ar);
    });
    expect(missing.map(([k, f]) => `${k} (written in ${f})`)).toEqual([]);
  });

  it('every order status has a label (the status events)', () => {
    const missing = Object.keys(VALID_ORDER_TRANSITIONS).filter(s => {
      const l = ORDER_EVENT_LABELS[`order.${s}`];
      return !l || !l.en.trim() || !hasArabic(l.ar);
    });
    expect(missing).toEqual([]);
  });

  it('an unknown kind is worded neutrally, never as its raw name', () => {
    expect(orderEventLabel('order.brand_new_thing', 'en')).toBe('Order update');
    expect(orderEventLabel('order.brand_new_thing', 'ar')).toBe('تحديث على الطلب');
    expect(orderEventLabel('order.shipped', 'ar')).toBe(ORDER_EVENT_LABELS['order.shipped'].ar);
  });

  it('both timeline pages read the shared words', () => {
    for (const f of [
      'apps/admin/src/components/order-timeline/OrderLifecycleTimeline.tsx',
      'apps/orders/src/app/orders/[orderId]/_components/OrderTimeline.tsx',
    ])
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toContain('orderEventLabel');
  });
});
