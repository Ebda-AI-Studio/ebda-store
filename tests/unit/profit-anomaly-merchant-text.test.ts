/** A finance warning is read by the merchant: product names, never internal ids, and no English term inside the Arabic text. */
import { describe, it, expect, vi } from 'vitest';

const PRODUCT_ID = '7f3a9c1e-0000-4000-8000-000000000001';
const seen = vi.hoisted(() => ({ prompt: '', arabic: '' }));

vi.mock('@ebda/database', () => ({
  prisma: {},
  AnomalyScope: { store: 'store' },
  withStore: async () => ({ id: 's1', name: 'Shop', slug: 'shop', currency: 'EGP' }),
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => {
  let paymentCounts = 0;
  return {
    storeDb: async () => ({
      payment: {
        // this week 5 refunds, the three weeks before none: a refund spike
        count: async () => (paymentCounts++ === 0 ? 5 : 0),
        findMany: async () => [],
      },
      inventoryHistory: {
        findMany: async () => [{ productId: PRODUCT_ID, type: 'sale', quantity: -1 }],
      },
      coupon: { findMany: async () => [] },
      product: {
        findMany: async () => [{ id: PRODUCT_ID, name: 'Mona Dates', nameAr: 'تمر منى' }],
      },
      profitAnomaly: { count: async () => 1 },
    }),
    storeWriter: async () => ({
      profitAnomaly: {
        create: async ({ data }: { data: { explanationAr: string } }) => {
          seen.arabic = data.explanationAr;
        },
      },
    }),
  };
});
vi.mock('../../apps/api/src/services/accounting/reports.service', () => ({
  profitAndLoss: async () => ({ totalRevenue: 0, expenses: [] }),
}));
vi.mock('../../apps/api/src/services/accounting/gemini-ai.service', () => ({
  callGemini: async ({ prompt }: { prompt: string }) => {
    seen.prompt = prompt;
    throw new Error('model unavailable');
  },
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({ sendAlert: async () => {} }));

import { runProfitAnomalyScan } from '../../apps/api/src/services/accounting/profit-anomaly.service';

describe('finance warning text', () => {
  it('gives the model product names, not ids, and writes the fallback in Arabic only', async () => {
    await runProfitAnomalyScan('s1');

    expect(seen.prompt).toContain('Mona Dates');
    expect(seen.prompt).not.toContain(PRODUCT_ID);
    expect(seen.prompt).toContain('ارتفاع المرتجعات');
    expect(seen.arabic).toContain('ارتفاع المرتجعات');
    expect(seen.arabic).not.toMatch(/[A-Za-z_]/);
  });
});
