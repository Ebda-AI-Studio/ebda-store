/** A deleted store's receipt never shows a false "Not submitted": the archived ETA row is joined, and an unmatched one is "not recorded". */
import { describe, it, expect } from 'vitest';
import { withArchivedEta } from '@api/lib/fiscal-archive-store';

const d = (over: object = {}) => ({
  orderId: 'o1',
  docType: 'receipt',
  etaStatus: null,
  etaUuid: null,
  ...over,
});

describe('withArchivedEta', () => {
  it('takes the latest sale receipt of the order from the archived eta rows', () => {
    const [r] = withArchivedEta(
      [d()],
      [
        { kind: 'sale', order_id: 'o1', seq: 1, status: 'rejected', uuid: 'u1' },
        { kind: 'sale', order_id: 'o1', seq: 2, status: 'accepted', uuid: 'u2' },
        { kind: 'sale', order_id: 'o2', seq: 9, status: 'rejected', uuid: 'u9' },
      ]
    );
    expect(r).toMatchObject({ etaStatus: 'accepted', etaUuid: 'u2', etaKnown: true });
  });
  it('no archived eta row for the order: not recorded, never "none"', () => {
    expect(withArchivedEta([d()], [])[0]).toMatchObject({ etaStatus: null, etaKnown: false });
  });
  it('a refund document is not matched to the sale receipt', () => {
    const rows = [{ kind: 'sale', order_id: 'o1', seq: 1, status: 'accepted', uuid: 'u1' }];
    expect(withArchivedEta([d({ docType: 'credit_note' })], rows)[0]).toMatchObject({
      etaKnown: false,
      etaStatus: null,
    });
  });
  it('a status already on the row stays and counts as known', () => {
    expect(withArchivedEta([d({ etaStatus: 'accepted' })], [])[0]).toMatchObject({
      etaStatus: 'accepted',
      etaKnown: true,
    });
  });
});
