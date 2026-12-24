/**
 * Row 629: the card payout routes and service around the ledger operation (which is proven on workerd,
 * apps/api/workers-do/gateway-payout.test.ts): who may import, what is sent on, and what an alert may say.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { importOp, storeStock, sendAlert, postManual, feeAccount } = vi.hoisted(() => ({
  postManual: vi.fn(),
  feeAccount: vi.fn(),
  importOp: vi.fn(),
  storeStock: vi.fn(),
  sendAlert: vi.fn(),
}));
vi.mock('@api/lib/repo-factory', async original => ({
  ...(await original<object>()),
  storeStock,
}));
vi.mock('@api/services/alerts.service', async original => ({
  ...(await original<object>()),
  sendAlert,
}));
vi.mock('@api/middleware/feature-gate', async original => ({
  ...(await original<object>()),
  // tagged, so the chain of a route shows which switches it needs
  requireFeature: (key: string) => Object.assign(() => undefined, { feature: key }),
}));

vi.mock('@api/services/accounting/journal.service', async original => ({
  ...(await original<object>()),
  postManualEntry: postManual,
}));
vi.mock('@api/services/accounting/account.service', async original => ({
  ...(await original<object>()),
  getSystemAccountIdByCode: feeAccount,
}));

import financeRoutes from '@api/routes/finance.routes';
import { rejectImpersonated } from '@api/middleware/auth';
import { postPayout } from '@api/services/accounting/payout.service';
import { importGatewayPayouts } from '@api/services/accounting/gateway-payout.service';

type Handler = { feature?: string };
const chain = (method: string, path: string): Handler[] =>
  (
    financeRoutes as unknown as {
      stack: Array<{
        route?: {
          path: string;
          methods: Record<string, boolean>;
          stack: Array<{ handle: Handler }>;
        };
      }>;
    }
  ).stack
    .find(
      l => l.route?.path === `/:storeId/finance/gateway-payouts${path}` && l.route.methods[method]
    )!
    .route!.stack.map(h => h.handle);
const switches = (method: string, path: string) =>
  chain(method, path).flatMap(h => (h.feature ? [h.feature] : []));

const HEAD = 'Settlement ID,Settlement Date,Merchant Order ID,Type,Amount,Fees,Net';
const answer = (over: object = {}) => ({
  outcome: 'posted',
  payoutId: 'p1',
  payoutRef: 'S1',
  holdReason: null,
  net: 100,
  unappliedCredit: 0,
  unappliedDebit: 0,
  shortfall: 0,
  ...over,
});
const run = (
  rows: string[],
  confirmSeparate: Parameters<typeof importGatewayPayouts>[1]['confirmSeparate'] = []
) =>
  importGatewayPayouts('store-1', {
    provider: 'kashier',
    csv: [HEAD, ...rows].join('\n'),
    confirmSeparate,
    userId: 'u1',
  });

beforeEach(() => {
  vi.clearAllMocks();
  storeStock.mockResolvedValue({ importGatewayPayout: importOp });
  importOp.mockResolvedValue(answer());
});

describe('card payout routes', () => {
  it('only the import needs the super-admin switch; reading and undoing work with it off', () => {
    expect(switches('post', '/import')).toEqual(['accounting.basic', 'accounting.gateway_payouts']);
    expect(switches('get', '')).toEqual(['accounting.basic']);
    expect(switches('get', '/:payoutId/lines')).toEqual(['accounting.basic']);
    expect(switches('post', '/:payoutId/undo')).toEqual(['accounting.basic']);
  });

  it('support staff inside a merchant account cannot undo', () => {
    expect(chain('post', '/:payoutId/undo')).toContain(rejectImpersonated);
    for (const path of ['settle', 'unsettle'])
      expect(chain('post', `/:payoutId/lines/:lineId/${path}`)).toContain(rejectImpersonated);
  });
});

describe('a payout typed by hand after the import (POST finance/payouts)', () => {
  const twin = vi.fn();
  const typed = (over: object = {}) =>
    postPayout(
      'store-1',
      {
        fromAccountId: 'a-1010',
        bankAccountId: 'a-1030',
        grossMinor: 10_000,
        feeMinor: 300,
        postedAt: '2026-12-02T10:00:00.000Z',
        confirmSeparate: false,
        ...over,
      },
      'u1'
    );
  beforeEach(() => {
    twin.mockReset();
    storeStock.mockResolvedValue({ gatewayPayoutTwin: twin });
    feeAccount.mockResolvedValue('a-5800');
    postManual.mockResolvedValue({ id: 'je1' });
  });

  it('asks before the same deposit is booked twice, by its net and date', async () => {
    twin.mockResolvedValue({ payoutId: 'p1', payoutRef: 'S1' });
    await expect(typed()).rejects.toMatchObject({
      statusCode: 409,
      code: 'PAYOUT_ALREADY_IMPORTED',
      details: { payoutId: 'p1' },
    });
    expect(twin).toHaveBeenCalledWith({ net: 9_700, date: new Date('2026-12-02T10:00:00.000Z') });
    expect(postManual).not.toHaveBeenCalled();
    await typed({ confirmSeparate: true });
    expect(postManual).toHaveBeenCalledTimes(1);
  });

  it('books it at once when no import matches, or the store has no such ledger', async () => {
    twin.mockResolvedValue(null);
    await typed();
    storeStock.mockResolvedValue(null);
    await typed();
    expect(postManual).toHaveBeenCalledTimes(2);
  });
});

describe('card payout import service', () => {
  it('one ledger section per payout, oldest first, always marked as an unproven format', async () => {
    await run(['S2,2026-12-05,O2,Payment,2,0,2', 'S1,2026-12-01,O1,Payment,1,0,1']);
    expect(importOp.mock.calls.map(c => c[0].payoutRef)).toEqual(['S1', 'S2']);
    expect(importOp.mock.calls[0][0]).toMatchObject({
      provider: 'kashier',
      formatVerified: false,
      userId: 'u1',
      confirmSeparate: [],
    });
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('confirming one payout confirms only that one, and only for the reason that was shown', async () => {
    await run(
      ['S1,2026-12-01,O1,Payment,1,0,1', 'S2,2026-12-05,O2,Payment,2,0,2'],
      [{ payoutRef: 'S2', reason: 'possible_duplicate' }]
    );
    expect(importOp.mock.calls.map(c => [c[0].payoutRef, c[0].confirmSeparate])).toEqual([
      ['S1', []],
      ['S2', ['possible_duplicate']],
    ]);
  });

  it('a file that cannot be recognised is a 422 and nothing reaches the ledger', async () => {
    await expect(
      importGatewayPayouts('store-1', {
        provider: 'kashier',
        csv: 'a,b\n1,2',
        confirmSeparate: [],
        userId: 'u1',
      })
    ).rejects.toMatchObject({ statusCode: 422, code: 'UNKNOWN_COLUMNS' });
    expect(importOp).not.toHaveBeenCalled();
  });

  it('a store with no ledger of its own is refused', async () => {
    storeStock.mockResolvedValue(null);
    await expect(run(['S1,2026-12-01,O1,Payment,1,0,1'])).rejects.toMatchObject({
      statusCode: 409,
      code: 'PAYOUTS_UNSUPPORTED',
    });
  });

  it('alerts on held, conflicting and unexplained money, both sides apart, with nothing from the file', async () => {
    importOp
      .mockResolvedValueOnce(
        answer({ outcome: 'held', holdReason: 'post_failed', errorCode: 'JOURNAL_UNBALANCED' })
      )
      .mockResolvedValueOnce(answer({ outcome: 'conflict' }))
      .mockResolvedValueOnce(answer({ unappliedCredit: 500, unappliedDebit: 500 }));
    await run([
      'SECRET-1,2026-12-01,ORDER-9,Payment,1,0,1',
      'SECRET-2,2026-12-02,ORDER-9,Payment,1,0,1',
      'SECRET-3,2026-12-03,ORDER-9,Payment,1,0,1',
    ]);
    const sent = sendAlert.mock.calls.map(c => c[0]);
    expect(sent.map(a => [a.source, a.level])).toEqual([
      ['gateway.payout.held', 'p1'],
      ['gateway.payout.conflict', 'info'],
      ['gateway.payout.unapplied', 'info'],
    ]);
    // 500 against 500 is not "nothing open"
    expect(sent[2].body).toContain('500 received');
    expect(sent[2].body).toContain('500 taken');
    expect(JSON.stringify(sent)).not.toMatch(/SECRET|ORDER-9/);
  });
});
