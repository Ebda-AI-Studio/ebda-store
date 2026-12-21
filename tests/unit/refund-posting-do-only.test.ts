/**
 * Register row 885: the Postgres refund-posting twin is gone. A full-refund posting goes through the store's Durable Object
 * ledger for ANY store, never Postgres, and a store with no DO ledger fails LOUD instead of silently skipping the reversal.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  journalRefund: vi.fn(async (_a: { orderId: string; reason?: string }) => ({ reversed: 3 })),
  noLedger: new Set<string>(),
  asked: [] as string[],
}));

vi.mock('@api/lib/repo-factory', () => ({
  storeMoney: async (storeId: string) => {
    h.asked.push(storeId);
    return h.noLedger.has(storeId) ? null : { journalRefund: h.journalRefund };
  },
}));

import { postRefundJournal } from '@api/services/accounting/posting/refund-posting';

describe('postRefundJournal (row 885)', () => {
  beforeEach(() => {
    h.journalRefund.mockClear();
    h.noLedger.clear();
    h.asked.length = 0;
  });

  it.each(['store-a', 'store-b', '09b5dbd1-1774-49b5-b781-e06d0ee7b0fe'])(
    'reverses through the DO ledger of %s and returns its count',
    async storeId => {
      const out = await postRefundJournal({ orderId: 'ord-1', storeId, reason: 'refund applied' });
      expect(out).toEqual({ reversed: 3 });
      expect(h.asked).toEqual([storeId]);
      expect(h.journalRefund).toHaveBeenCalledExactlyOnceWith({
        orderId: 'ord-1',
        reason: 'refund applied',
      });
    }
  );

  it('a store with no DO ledger throws, and nothing is reversed', async () => {
    h.noLedger.add('store-x');
    await expect(postRefundJournal({ orderId: 'ord-1', storeId: 'store-x' })).rejects.toThrow(
      /no Durable Object ledger/
    );
    expect(h.journalRefund).not.toHaveBeenCalled();
  });

  it('the module no longer touches Prisma, the Postgres journal service or RLS helpers', () => {
    const src = readFileSync('apps/api/src/services/accounting/posting/refund-posting.ts', 'utf8');
    expect(src).not.toMatch(
      /@prisma\/client|journal\.service|withRls|order-scope|[$]queryRaw|reverseEntry/
    );
  });
});
