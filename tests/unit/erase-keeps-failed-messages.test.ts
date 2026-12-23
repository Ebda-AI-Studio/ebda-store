/**
 * Erasing a shopper removes no failed mail or text (`email:failed`, `sms:failed`). Runs the real erasure of a store on its
 * Durable Object with the store calls mocked.
 */
import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({
  call: vi.fn(),
  eraseShopper: vi.fn(),
  lrem: vi.fn(async () => 1),
  set: vi.fn(async (_key: string, _value: string) => 'OK'),
}));

vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => 'sent') }));
vi.mock('@api/services/redis.service', () => ({
  redis: {
    setUserTokenVersion: vi.fn(async () => undefined),
    clearUserTokenVersion: vi.fn(async () => undefined),
    isAvailable: () => true,
    getClient: () => ({
      lrange: async () => [
        JSON.stringify({ storeId: 'store-1', options: { to: 'a@b.co' } }),
        JSON.stringify({ storeId: 'store-1', recipientPhone: '+201001234567' }),
      ],
      lrem: h.lrem,
      set: h.set,
    }),
  },
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/customer-auth', async importOriginal => ({
  ...(await importOriginal<object>()),
  customerAuthRoute: vi.fn(async () => ({
    kind: 'do',
    client: { storeId: 'store-1', call: h.call },
  })),
}));
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeRepo: vi.fn(async () => ({ money: { eraseShopper: h.eraseShopper } })),
  storeDb: vi.fn(async () => ({})),
}));
vi.mock('@api/services/shopper-push-ids', () => ({
  shopperOneSignalPlayerIds: vi.fn(async () => []),
}));
vi.mock('@api/lib/wa/buyer-key', async importOriginal => ({
  ...(await importOriginal<object>()),
  buyerKeyForErasure: vi.fn(async () => undefined),
}));
vi.mock('@api/lib/customer-pg-scrub', () => ({ scrubOrEnqueue: vi.fn(async () => undefined) }));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));

import { AuthService } from '@api/services/auth.service';

describe('erasing a customer keeps their failed mails and texts', () => {
  it('removes nothing from either list, also for a verified address', async () => {
    const profile = {
      id: 'u1',
      role: 'customer',
      email: 'a@b.co',
      emailVerified: true,
      phone: '01001234567',
      avatar: null,
    };
    h.eraseShopper.mockResolvedValue({
      orderIds: [],
      buyerKeys: [],
      since: null,
      receiptIds: [],
      crmChecked: true,
      crmRowsScrubbed: 0,
      crmAmbiguous: false,
    });
    h.call.mockImplementation(async (method: string) =>
      method === 'getProfile' ? profile : { erased: true, tokenVersion: null }
    );

    await AuthService.eraseAccount('u1', { actorId: 'admin-1', storeHint: 'store-1' });

    expect(h.eraseShopper).toHaveBeenCalledTimes(1);
    expect(h.lrem).not.toHaveBeenCalled();
    // the replay of their failed mails is blocked, by a mark that does not hold the address
    expect(h.set).toHaveBeenCalled();
    expect(String(h.set.mock.calls[0]![0])).toMatch(/^erased-recipient:store-1:[0-9a-f]{64}$/);
  });
});
