/**
 * Register G63 (2): a broadcast to a store with no subscriber was never logged, so it was missing from "recent broadcasts",
 * and the API answered a made-up id.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ create: vi.fn(async (_a: unknown) => ({ id: 'log-1' })) }));

vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() } }));
// made-up values of the sizes the service checks (65 and 32 bytes), new on every run
vi.mock('@api/config', async () => {
  const { randomBytes } = await import('node:crypto');
  return {
    config: {
      vapidPublicKey: randomBytes(65).toString('base64url'),
      vapidPrivateKey: randomBytes(32).toString('base64url'),
      vapidSubject: 'mailto:a@b.c',
    },
  };
});
vi.mock('@api/lib/analytics-backend', () => ({
  analyticsWrite: async (_id: string, _onDo: unknown, pg: () => Promise<unknown>) => pg(),
}));
vi.mock('@ebda/database', () => ({
  currentStoreId: () => 's1',
  prisma: {},
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ notificationLog: { create: h.create } }),
}));
vi.mock('@api/lib/jobs/store-db', () => ({
  withStoreRw: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ pushSubscription: { findMany: async () => [], deleteMany: vi.fn() } }),
}));
vi.mock('@api/services/notification-config.service', () => ({
  notificationConfigService: { getConfig: async () => ({ enabled: true }) },
}));
vi.mock('@api/lib/store-operational', () => ({ assertStoreOperational: async () => undefined }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { pushService } = await import('@api/services/push.service');

describe('a push send to nobody', () => {
  beforeEach(() => h.create.mockClear());

  it('a broadcast is logged, and answers the id of that log row', async () => {
    const result = await pushService.broadcastToStore('s1', {
      titleEn: 'Sale',
      titleAr: 'تخفيضات',
      bodyEn: 'Today',
      bodyAr: 'النهاردة',
    });

    expect(result).toMatchObject({ skipped: 'no_subscribers', recipients: 0, logId: 'log-1' });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0]![0]).toMatchObject({
      data: {
        storeId: 's1',
        event: 'push_broadcast',
        status: 'failed',
        error: 'no_subscribers',
        metadata: { tokenCount: 0, successCount: 0, failureCount: 0 },
      },
    });
  });

  it("one shopper's order push with no device writes no log row", async () => {
    await pushService.sendToStore('s1', 't', 'b', undefined, { customerId: 'u1' });
    expect(h.create).not.toHaveBeenCalled();
  });
});
