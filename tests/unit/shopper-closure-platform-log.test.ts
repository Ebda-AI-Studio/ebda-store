/** SHOPPER-LOGS-ERASE-1222: closing a shopper account on its store cleans the platform log, after both halves of the erasure. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ steps: [] as string[], logFails: false }));

vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@ebda/database', () => ({ prisma: {}, Prisma: {} }));
vi.mock('@api/services/redis.service', () => ({
  redis: { isAvailable: () => false, getClient: vi.fn() },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => 'sent') }));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: vi.fn(async () => undefined) } }));
vi.mock('@api/lib/wa/buyer-key', () => ({ buyerKeyForErasure: async () => null }));
vi.mock('@api/lib/customer-pg-scrub', () => ({ scrubOrEnqueue: async () => undefined }));
vi.mock('@api/services/shopper-push-ids', () => ({ shopperOneSignalPlayerIds: async () => [] }));
vi.mock('@api/services/shopper-platform-log', () => ({
  markShopperSignInLines: async (userId: string, key: string) => {
    h.steps.push(`mark:${userId}:${key}`);
  },
  eraseShopperPlatformLog: async (userId: string) => {
    h.steps.push(`log:${userId}`);
    if (h.logFails) throw new Error('database busy');
  },
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({}),
  storeRepo: async () => ({
    money: {
      eraseShopper: async () => {
        h.steps.push('store');
        return {
          orderIds: [],
          buyerKeys: [],
          since: null,
          provenBuyerKey: null,
          receiptIds: [],
          crmChecked: true,
          crmRowsScrubbed: 0,
          crmAmbiguous: false,
        };
      },
    },
  }),
}));

import { AuthService } from '@api/services/auth.service';

const client = {
  storeId: 's1',
  call: async (op: string) => {
    if (op === 'getProfile')
      return { id: 'u1', role: 'customer', email: 'a@x.co', phone: null, avatar: null };
    h.steps.push(op);
    return { erased: true, tokenVersion: null };
  },
};
const close = () =>
  (
    AuthService as unknown as {
      eraseOnDo(c: unknown, userId: string, o: Record<string, unknown>): Promise<unknown>;
    }
  ).eraseOnDo(client, 'u1', { actorId: 'u1' });

describe('closing a shopper account', () => {
  beforeEach(() => {
    h.steps.length = 0;
    h.logFails = false;
  });

  it('marks the sign-in lines while the address is known, and cleans after both halves', async () => {
    await close();
    expect(h.steps).toEqual(['mark:u1:s1:a@x.co', 'store', 'eraseCustomer', 'log:u1']);
  });

  it('still succeeds when the log cannot be cleaned now: the account is closed and the job does it again', async () => {
    h.logFails = true;
    await expect(close()).resolves.toMatchObject({ crmChecked: true });
  });
});
