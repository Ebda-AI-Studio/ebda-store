import { describe, expect, it } from 'vitest';
import { statusTimelineRows } from '../order-timeline';

const at = (s: string) => new Date(`2026-12-14T${s}Z`);

describe('order timeline status rows', () => {
  it('shows confirm, ship and cancel from the OrderEvents, with from/to, even with no audit row (a shipment booking writes none)', () => {
    const rows = statusTimelineRows(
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
    expect(statusTimelineRows(events, audits, true)[0].actorName).toBe('Sara Owner');
    expect(statusTimelineRows(events, audits, false)[0].actorName).toBeUndefined();
  });

  it('skips bookkeeping markers that share the table (partial-return restore, coupon override)', () => {
    const rows = statusTimelineRows(
      [
        { fromStatus: null, toStatus: 'partial_return_restored:abc', createdAt: at('05:00:00') },
        { fromStatus: 'confirmed', toStatus: 'processing', createdAt: at('05:00:02') },
      ],
      [],
      true
    );
    expect(rows.map(r => r.kind)).toEqual(['order.processing']);
  });
});
