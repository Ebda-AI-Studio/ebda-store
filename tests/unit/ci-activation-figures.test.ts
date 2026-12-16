/**
 * Register rows 3266 and 3267 (activation figures): per shop, the middle value of the minutes from a cash-on-delivery order to the owner's
 * confirmation, and the share of orders old enough to have arrived that were delivered AND paid. Pure fold + view: events in, numbers out.
 * Tenant scope: another store's events never count (the same filter the rest of the fold uses; a two-store test fails if it is removed).
 */
import { describe, expect, it } from 'vitest';
import type { CiEnvelope } from '../../apps/api/src/lib/ci/envelope';
import { foldActivation, viewOf } from '../../apps/api/src/lib/ci/aggregate/activation-file';

const A = '3f6f0a52-6b0a-4c55-8e38-2b2b6b1c8a10';
const B = '4a7a1b63-7c1b-4d66-9f49-3c3c7c2d9b21';
const DAY = 86_400_000;
const T0 = Date.parse('2026-11-03T09:00:00Z');
const NOW = T0 + 30 * DAY;
let n = 0;
function ev(
  storeId: string,
  type: string,
  at: number,
  orderId: string,
  data: Record<string, unknown> = {}
): CiEnvelope {
  n += 1;
  return {
    v: 1,
    eventId: `01H${String(n).padStart(23, '0')}`.slice(0, 26),
    type,
    occurredAt: at,
    recordedAt: at,
    product: 'store',
    storeId,
    xstore: false,
    orderId,
    buyerKey: null,
    keyVersion: 1,
    data,
  } as unknown as CiEnvelope;
}
const placed = (s: string, at: number, o: string) =>
  ev(s, 'order.placed', at, o, {
    totalMinor: 1,
    currency: 'EGP',
    paymentMethod: 'cod',
    channel: 'web',
    itemCount: 1,
    areaKey: null,
    isFirstOrderForBuyerInStore: null,
  });
const confirmed = (s: string, at: number, o: string, minutes: number | null) =>
  ev(s, 'order.cod_confirmed', at, o, {
    confirmedVia: 'call',
    minutesToConfirm: minutes,
    areaKey: null,
  });
const paid = (s: string, at: number, o: string) =>
  ev(s, 'payment.captured', at, o, {
    provider: 'cod',
    methodKind: 'cod',
    totalMinor: 1,
    failureCode: null,
  });
const delivered = (s: string, at: number, o: string) =>
  ev(s, 'shipment.delivered', at, o, {
    carrier: 'bosta',
    codMinor: 0,
    hoursSincePickup: 2,
    attempts: 1,
  });

describe('row 3266: minutes from a new order to the owner confirmation', () => {
  it('is the middle value of the confirmed orders, and null with none', () => {
    const events = [
      confirmed(A, T0 + 1, 'o1', 30),
      confirmed(A, T0 + 2, 'o2', 90),
      confirmed(A, T0 + 3, 'o3', 600),
      confirmed(A, T0 + 4, 'o4', null),
    ];
    const v = viewOf(foldActivation(null, A, events), A, NOW);
    expect(v.confirmMedianMinutes).toBe(90);
    expect(v.confirmedOrders).toBe(3);
    expect(viewOf(foldActivation(null, A, []), A, NOW).confirmMedianMinutes).toBeNull();
  });

  it('another store never counts (tenant scope)', () => {
    const events = [confirmed(A, T0 + 1, 'o1', 30), confirmed(B, T0 + 2, 'ob', 5000)];
    const v = viewOf(foldActivation(null, A, events), A, NOW);
    expect(v.confirmMedianMinutes).toBe(30);
    expect(v.confirmedOrders).toBe(1);
  });
});

describe('row 3267: share of orders delivered and paid, among orders old enough', () => {
  it('counts only orders at least 14 days old; the share is delivered AND paid over those', () => {
    const events = [
      placed(A, T0, 'o1'),
      paid(A, T0 + 1000, 'o1'),
      delivered(A, T0 + 2000, 'o1'),
      placed(A, T0, 'o2'),
      delivered(A, T0 + 2000, 'o2'),
      placed(A, T0, 'o3'),
      paid(A, T0 + 1000, 'o3'),
      placed(A, T0, 'o4'),
      placed(A, NOW - DAY, 'new'),
      paid(A, NOW - DAY + 5, 'new'),
      delivered(A, NOW - DAY + 9, 'new'),
    ];
    const v = viewOf(foldActivation(null, A, events), A, NOW);
    expect(v.matureOrders).toBe(4);
    expect(v.deliveredPaidPercent).toBe(25);
  });

  it('an order the merchant marked delivered by hand (order.delivered, no shipment event) counts as delivered', () => {
    const handDelivered = (s: string, at: number, o: string) =>
      ev(s, 'order.delivered', at, o, { byActor: 'merchant', totalMinor: 1 });
    const events = [
      placed(A, T0, 'o1'),
      paid(A, T0 + 1000, 'o1'),
      handDelivered(A, T0 + 2000, 'o1'),
      placed(A, T0, 'o2'),
      paid(A, T0 + 1000, 'o2'),
    ];
    const v = viewOf(foldActivation(null, A, events), A, NOW);
    expect(v.matureOrders).toBe(2);
    expect(v.deliveredPaidPercent).toBe(50);
  });

  it('an order with BOTH delivered events counts once, at the earliest instant', () => {
    const both = [
      placed(A, T0, 'o1'),
      paid(A, T0 + 1, 'o1'),
      delivered(A, T0 + 500, 'o1'),
      ev(A, 'order.delivered', T0 + 100, 'o1', { byActor: 'merchant', totalMinor: 1 }),
    ];
    const f = foldActivation(null, A, both);
    expect(f.orders?.['o1']?.delivered).toBe(T0 + 100);
    expect(viewOf(f, A, NOW).deliveredPaidPercent).toBe(100);
    expect(viewOf(f, A, NOW).matureOrders).toBe(1);
  });

  it('is null (not 0 %) while no order is old enough', () => {
    const v = viewOf(foldActivation(null, A, [placed(A, NOW - DAY, 'o1')]), A, NOW);
    expect(v.deliveredPaidPercent).toBeNull();
    expect(v.matureOrders).toBe(0);
  });

  it('another store never counts (tenant scope)', () => {
    const events = [
      placed(A, T0, 'o1'),
      paid(A, T0 + 1, 'o1'),
      delivered(A, T0 + 2, 'o1'),
      placed(B, T0, 'ob'),
    ];
    const v = viewOf(foldActivation(null, A, events), A, NOW);
    expect(v.matureOrders).toBe(1);
    expect(v.deliveredPaidPercent).toBe(100);
  });
});

describe('the fold stays idempotent and bounded', () => {
  it('replaying the same events, in any order, writes the same file', () => {
    const events = [
      placed(A, T0, 'o1'),
      paid(A, T0 + 1, 'o1'),
      delivered(A, T0 + 2, 'o1'),
      confirmed(A, T0 + 3, 'o1', 45),
    ];
    const once = foldActivation(null, A, events);
    expect(foldActivation(once, A, events)).toEqual(once);
    expect(foldActivation(null, A, [...events].reverse())).toEqual(once);
  });

  it('keeps at most 100 orders per figure (the earliest)', () => {
    const events = Array.from({ length: 130 }, (_, i) => [
      placed(A, T0 + i * 1000, `o${String(i).padStart(3, '0')}`),
      confirmed(A, T0 + i * 1000 + 1, `o${String(i).padStart(3, '0')}`, i),
    ]).flat();
    const f = foldActivation(null, A, events);
    expect(Object.keys(f.orders ?? {}).length).toBe(100);
    expect(Object.keys(f.confirm ?? {}).length).toBe(100);
    expect(f.orders?.['o000']).toBeDefined();
    expect(f.orders?.['o129']).toBeUndefined();
  });

  it('an older file without the new fields still reads', () => {
    const old = {
      v: 1,
      storeId: A,
      signupAt: null,
      steps: {},
      firstOrder: null,
      help: {},
      trail: {},
    } as const;
    const v = viewOf(old as never, A, NOW);
    expect(v.confirmMedianMinutes).toBeNull();
    expect(v.deliveredPaidPercent).toBeNull();
  });
});
