/**
 * S3-O7: the post-payment fan-out for an order a courier statement marked paid is DEFERRED to the request's commit
 * and awaited, never fired inside the open transaction and never dropped.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  queued: [] as Array<() => Promise<unknown>>,
  importCodRemittances: vi.fn(),
  alert: vi.fn(),
}));
vi.mock('@api/services/alerts.service', () => ({
  sendAlert: (...a: unknown[]) => h.alert(...a),
}));

vi.mock('@ebda/database', () => ({ prisma: {} }));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(),
  storeStock: async () => ({ importCodRemittances: h.importCodRemittances }),
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { send: (...a: unknown[]) => h.send(...a) },
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// the "commit": work is queued and only runs when the test flushes it
vi.mock('@api/lib/after-tenant-commit', () => ({
  deferAfterTenantCommit: (_name: string, run: () => Promise<unknown>) => {
    h.queued.push(run);
    return Promise.resolve(null);
  },
}));

const REPOSTED = {
  entries: 0,
  lines: 0,
  stillPending: 0,
  skipped: [],
  courierPayable: [],
  courierPayableChanged: [],
  beforeCutover: [],
  beforeCutoverChanged: false,
};
const CSV = 'tracking_number,collected,fee,date,reference\nT1,50.00,0.00,2026-10-01,L1';

beforeEach(() => {
  vi.clearAllMocks();
  h.queued.length = 0;
  h.send.mockResolvedValue(undefined);
  h.importCodRemittances.mockResolvedValue({
    inserted: 1,
    duplicates: 0,
    unmatched: 0,
    settled: [{ orderId: 'o1', paymentId: 'p1' }],
    flagged: [],
    journal: {
      posted: false,
      skipped: 'accounting_disabled',
      bank: 0,
      fees: 0,
      applied: 0,
      unapplied: 0,
      lineCount: 0,
      heldForReview: 0,
      postingPending: false,
    },
    heldDuplicates: [],
    reposted: REPOSTED,
  });
});

describe('COD statement fan-out', () => {
  it('is deferred until commit, then sent once per settled order', async () => {
    const { CodReconciliationService } = await import('@api/services/cod-reconciliation.service');
    await new CodReconciliationService().importSettlement('s1', 'bosta', CSV);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.queued).toHaveLength(1);
    await Promise.all(h.queued.map(f => f()));
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith({
      name: 'order/created',
      data: { orderId: 'o1', storeId: 's1', paymentMethod: 'cod', locale: undefined },
    });
  });

  it('an already-refunded order raises an info alert and never the "refund the customer" P1; an unrefunded closed one still does', async () => {
    const base = await h.importCodRemittances();
    h.importCodRemittances.mockResolvedValue({
      ...base,
      settled: [],
      flagged: [
        { orderId: 'o5', reason: 'order_refunded' },
        { orderId: 'o3', reason: 'order_closed' },
      ],
    });
    const { CodReconciliationService } = await import('@api/services/cod-reconciliation.service');
    await new CodReconciliationService().importSettlement('s1', 'bosta', CSV);
    const calls = h.alert.mock.calls.map(
      c => c[0] as { level: string; source: string; body: string }
    );
    const closed = calls.filter(a => a.source === 'cod.remittance.order_closed');
    const refunded = calls.filter(a => a.source === 'cod.remittance.order_refunded');
    expect(closed).toHaveLength(1);
    expect(closed[0].body).toMatch(/^1 statement line/);
    expect(refunded).toHaveLength(1);
    expect(refunded[0].level).toBe('info');
    expect(refunded[0].body).not.toMatch(/refund the customer/);
  });

  it('alerts on voided COD without sending a paid fan-out', async () => {
    const base = await h.importCodRemittances();
    h.importCodRemittances.mockResolvedValue({
      ...base,
      settled: [],
      flagged: [{ orderId: 'voided', reason: 'order_voided' }],
    });
    const { CodReconciliationService } = await import('@api/services/cod-reconciliation.service');
    await new CodReconciliationService().importSettlement('s1', 'bosta', CSV);
    expect(h.alert).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'cod.remittance.order_voided',
        title:
          'Cash collected on an order that no longer takes cash. Check whether the customer got the goods and what they paid before you give money back',
      })
    );
    expect(h.queued).toHaveLength(0);
  });

  it('a statement that settles nothing defers nothing', async () => {
    h.importCodRemittances.mockResolvedValue({
      inserted: 0,
      duplicates: 1,
      unmatched: 0,
      settled: [],
      flagged: [],
      journal: {
        posted: false,
        skipped: 'accounting_disabled',
        bank: 0,
        fees: 0,
        applied: 0,
        unapplied: 0,
        lineCount: 0,
        heldForReview: 0,
        postingPending: false,
      },
      heldDuplicates: [],
      reposted: REPOSTED,
    });
    const { CodReconciliationService } = await import('@api/services/cod-reconciliation.service');
    await new CodReconciliationService().importSettlement('s1', 'bosta', CSV);
    expect(h.queued).toHaveLength(0);
  });

  it('a posting that failed is alerted (P1) and the response says posting is pending; accounting off is alerted too', async () => {
    const base = await h.importCodRemittances();
    h.importCodRemittances.mockResolvedValue({
      ...base,
      settled: [],
      journal: {
        ...base.journal,
        skipped: 'post_failed',
        postingPending: true,
        lineCount: 2,
        errorCode: 'X',
      },
    });
    const { CodReconciliationService } = await import('@api/services/cod-reconciliation.service');
    const r = await new CodReconciliationService().importSettlement('s1', 'bosta', CSV);
    expect(r.journal.postingPending).toBe(true);
    expect(h.alert).toHaveBeenCalledTimes(1);
    expect(h.alert.mock.calls[0][0]).toMatchObject({
      level: 'p1',
      scope: 'store',
      source: 'cod.remittance.journal.pending',
    });
    h.alert.mockClear();
    h.importCodRemittances.mockResolvedValue({
      ...base,
      settled: [],
      journal: { ...base.journal, skipped: 'accounting_disabled' },
    });
    await new CodReconciliationService().importSettlement('s1', 'bosta', CSV);
    expect(h.alert.mock.calls[0][0]).toMatchObject({
      level: 'info',
      source: 'cod.remittance.accounting.disabled',
    });
  });
});
