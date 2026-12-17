import { describe, expect, it } from 'vitest';
import { buildStatusTimeline } from '../order-timeline';

const at = (s: string) => new Date(`2026-12-14T${s}Z`);

describe('order timeline status rows', () => {
  it('shows confirm, ship and cancel from the OrderEvents, with from/to, even with no audit row (a shipment booking writes none)', () => {
    const { rows } = buildStatusTimeline(
      [
        { fromStatus: 'pending', toStatus: 'confirmed', createdAt: at('05:00:00') },
        { fromStatus: 'confirmed', toStatus: 'shipped', createdAt: at('05:00:01') },
        { fromStatus: 'shipped', toStatus: 'cancelled', createdAt: at('06:00:00') },
      ],
      [],
      true
    );
    expect(rows.map(r => r.kind)).toEqual(['order.confirmed', 'order.shipped', 'order.cancelled']);
    expect(rows[0]).toMatchObject({ fromStatus: 'pending', toStatus: 'confirmed' });
  });

  it('lends the actor of the status route audit row (newStatus key) and hides it from non-viewers', () => {
    const events = [{ fromStatus: 'pending', toStatus: 'confirmed', createdAt: at('05:00:00') }];
    const audits = [
      {
        action: 'order.status.updated',
        createdAt: at('05:00:01'),
        details: { previousStatus: 'pending', newStatus: 'confirmed' },
        actorName: 'Sara Owner',
      },
    ];
    expect(buildStatusTimeline(events, audits, true).rows[0].actorName).toBe('Sara Owner');
    expect(buildStatusTimeline(events, audits, false).rows[0].actorName).toBeUndefined();
  });

  it('skips bookkeeping markers that share the table (partial-return restore, coupon override)', () => {
    const { rows } = buildStatusTimeline(
      [
        { fromStatus: null, toStatus: 'partial_return_restored:abc', createdAt: at('05:00:00') },
        { fromStatus: 'confirmed', toStatus: 'processing', createdAt: at('05:00:02') },
      ],
      [],
      true
    );
    expect(rows.map(r => r.kind)).toEqual(['order.processing']);
  });

  // The assistant's own status rows carry `via` and `conversationId` only: no status. Fixed times, never the wall clock.
  const tool = (time: string, name: string) => ({
    action: 'order.status_updated',
    createdAt: at(time),
    details: { via: 'assistant', conversationId: 'c1' },
    actorName: name,
  });
  const named = (action: string, time: string, name: string) => ({
    action,
    createdAt: at(time),
    details: {},
    actorName: name,
  });

  it('shipped then cancelled: the cancelled row takes the cancelled event, the status-less row takes shipped, nothing shows twice', () => {
    const events = [
      { fromStatus: 'confirmed', toStatus: 'shipped', createdAt: at('10:00:00') },
      { fromStatus: 'shipped', toStatus: 'cancelled', createdAt: at('10:00:30') },
    ];
    const assistant = tool('10:00:28', 'Sara Assistant');
    const cancelRow = named('order.cancelled', '10:00:34', 'Omar Owner');
    const { rows, covered } = buildStatusTimeline(events, [assistant, cancelRow], true);
    expect(rows.map(r => [r.kind, r.actorName])).toEqual([
      ['order.shipped', 'Sara Assistant'],
      ['order.cancelled', 'Omar Owner'],
    ]);
    expect(covered).toEqual(new Set([assistant, cancelRow]));
  });

  it('delivered followed at once by a full provider money-back: each event keeps its own row and name', () => {
    const events = [
      { fromStatus: 'shipped', toStatus: 'delivered', createdAt: at('10:00:00') },
      { fromStatus: 'delivered', toStatus: 'refunded', createdAt: at('10:00:02') },
    ];
    const assistant = tool('10:00:03', 'Sara Assistant');
    const provider = named('order.refund_via_provider', '10:00:06', 'Omar Owner');
    const { rows, covered } = buildStatusTimeline(events, [assistant, provider], true);
    expect(rows.map(r => [r.kind, r.actorName])).toEqual([
      ['order.delivered', 'Sara Assistant'],
      ['order.refunded', 'Omar Owner'],
    ]);
    expect(covered.size).toBe(2);
  });

  it('a carrier event just after the assistant row never takes its name', () => {
    const events = [
      { fromStatus: 'confirmed', toStatus: 'shipped', createdAt: at('10:00:00') },
      { fromStatus: 'shipped', toStatus: 'delivered', createdAt: at('10:00:10') },
    ];
    const { rows } = buildStatusTimeline(events, [tool('10:00:09', 'Sara Assistant')], true);
    expect(rows.map(r => [r.kind, r.actorName])).toEqual([
      ['order.shipped', 'Sara Assistant'],
      ['order.delivered', undefined],
    ]);
  });

  it('a status-less row with no event at or before it covers nothing and stays as its own row', () => {
    const events = [{ fromStatus: 'shipped', toStatus: 'delivered', createdAt: at('10:00:10') }];
    const { rows, covered } = buildStatusTimeline(events, [tool('10:00:09', 'Sara')], true);
    expect(rows[0].actorName).toBeUndefined();
    expect(covered.size).toBe(0);
  });

  // The merchant's Ship button books a shipment, and the booking moves the order to shipped as a system event (no actor).
  // The route's own row now names who pressed it and the status; it lends the name and stays on the timeline as the booking.
  it('a shipment booking row that names shipped lends its person to the shipped event and stays as its own row', () => {
    const events = [{ fromStatus: 'processing', toStatus: 'shipped', createdAt: at('10:00:00') }];
    const booking = {
      action: 'shipment.booked',
      createdAt: at('10:00:02'),
      details: { toStatus: 'shipped', carrier: 'manual' },
      actorName: 'Omar Owner',
    };
    const { rows, covered } = buildStatusTimeline(events, [booking], true);
    expect(rows[0].actorName).toBe('Omar Owner');
    expect(covered.has(booking)).toBe(false);
    expect(buildStatusTimeline(events, [booking], false).rows[0].actorName).toBeUndefined();
  });

  it('a stored booking row that names no status never lends a name (old rows are not guessed)', () => {
    const events = [{ fromStatus: 'processing', toStatus: 'shipped', createdAt: at('10:00:00') }];
    const old = named('shipment.booked', '10:00:02', 'Omar Owner');
    expect(buildStatusTimeline(events, [old], true).rows[0].actorName).toBeUndefined();
  });
});
