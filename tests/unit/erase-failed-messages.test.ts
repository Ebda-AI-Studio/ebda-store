/**
 * A mail that failed to send is kept with its recipient and body (`email:failed`). Erasing a customer of a store on its Durable
 * Object drops the mails to their verified address once the store has agreed to the erasure.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  call: vi.fn(),
  eraseShopper: vi.fn(),
  scrub: vi.fn(),
  drop: vi.fn(),
  redisClient: {},
  redisUp: true,
  alert: vi.fn(async (..._a: unknown[]) => 'sent'),
}));

vi.mock('@api/lib/dead-letter', async importOriginal => ({
  ...(await importOriginal<object>()),
  dropRecipientDeadLetters: h.drop,
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: h.alert }));
vi.mock('@api/services/redis.service', () => ({
  redis: {
    setUserTokenVersion: vi.fn(async () => undefined),
    clearUserTokenVersion: vi.fn(async () => undefined),
    isAvailable: () => h.redisUp,
    getClient: () => h.redisClient,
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
vi.mock('@api/lib/customer-pg-scrub', () => ({ scrubOrEnqueue: h.scrub }));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: vi.fn(async () => ({ ids: [] })) } }));

import { AuthService } from '@api/services/auth.service';

const erased = {
  orderIds: [],
  buyerKeys: [],
  since: null,
  receiptIds: [],
  crmChecked: true,
  crmRowsScrubbed: 0,
  crmAmbiguous: false,
};
const profile = {
  id: 'u1',
  role: 'customer',
  email: 'a@b.co',
  emailVerified: true,
  phone: null,
  avatar: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.eraseShopper.mockResolvedValue(erased);
  h.scrub.mockResolvedValue(undefined);
  h.drop.mockResolvedValue(0);
  h.redisUp = true;
  h.call.mockImplementation(async (method: string) =>
    method === 'getProfile' ? profile : { erased: true, tokenVersion: null }
  );
});

describe('erasing a customer drops the failed mails to their verified address', () => {
  const run = () => AuthService.eraseAccount('u1', { actorId: 'admin-1', storeHint: 'store-1' });
  const who = { storeId: 'store-1', verifiedEmail: 'a@b.co' };

  it('matches on the address as it was, in that store only', async () => {
    await run();
    expect(h.drop).toHaveBeenCalledExactlyOnceWith(h.redisClient, who);
  });

  it('happens even when the identity half then fails', async () => {
    h.call.mockImplementation(async (method: string) => {
      if (method === 'eraseCustomer') throw new Error('identity down');
      return method === 'getProfile' ? profile : { tokenVersion: 2 };
    });
    await expect(run()).rejects.toMatchObject({ code: 'ERASURE_INCOMPLETE' });
    expect(h.drop).toHaveBeenCalledExactlyOnceWith(h.redisClient, who);
  });

  // the lists have no time limit: a drop that did not happen must reach a person, without the address
  const paged = () => {
    expect(h.alert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ level: 'p1', context: { userId: 'u1', storeId: 'store-1' } })
    );
    expect(JSON.stringify(h.alert.mock.calls)).not.toContain('a@b.co');
  };

  it('a Redis failure never stops the erasure, and pages', async () => {
    h.drop.mockRejectedValueOnce(new Error('redis down'));
    await expect(run()).resolves.toMatchObject({ crmChecked: true });
    paged();
  });

  it('an unavailable Redis never stops the erasure, and pages', async () => {
    h.redisUp = false;
    await expect(run()).resolves.toMatchObject({ crmChecked: true });
    expect(h.drop).not.toHaveBeenCalled();
    paged();
  });

  it('drops nothing when the store half refuses the erasure', async () => {
    h.eraseShopper.mockRejectedValueOnce(new Error('open order'));
    await expect(run()).rejects.toThrow('open order');
    expect(h.drop).not.toHaveBeenCalled();
  });
});
