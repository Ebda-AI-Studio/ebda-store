/**
 * A push message over the push services' limit is refused by every device. The API used to send it anyway and report success.
 * The stand-in push service below refuses like the real ones: by the encrypted size that the real `web-push` library produces.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createECDH, randomBytes } from 'node:crypto';

const h = vi.hoisted(() => ({ send: vi.fn(), subs: [] as Array<Record<string, string>> }));

vi.mock('web-push', async orig => {
  const real = (await orig<{ default: Record<string, unknown> }>()).default;
  return { default: { ...real, setVapidDetails: vi.fn(), sendNotification: h.send } };
});
vi.mock('@api/config', () => ({
  // made-up values of the right shape (65 and 32 bytes of base64url)
  config: {
    vapidPublicKey: 'B'.repeat(87),
    vapidPrivateKey: 'A'.repeat(43),
    vapidSubject: 'mailto:a@b.c',
  },
}));
vi.mock('@api/lib/analytics-backend', () => ({ analyticsWrite: vi.fn(async () => undefined) }));
vi.mock('@ebda/database', () => ({ currentStoreId: () => 's1', prisma: {}, withStore: vi.fn() }));
vi.mock('@api/lib/jobs/store-db', () => ({
  withStoreRw: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ pushSubscription: { findMany: async () => h.subs, deleteMany: vi.fn() } }),
}));
vi.mock('@api/services/notification-config.service', () => ({
  notificationConfigService: { getConfig: async () => ({ enabled: true }) },
}));
vi.mock('@api/lib/store-operational', () => ({ assertStoreOperational: async () => undefined }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { pushService } = await import('@api/services/push.service');
const { pushBroadcastMessage } = await import('@ebda/shared');
const realWebPush = (
  await vi.importActual<{
    default: {
      generateRequestDetails: (s: unknown, p: string, o: unknown) => { body: Buffer };
    };
  }>('web-push')
).default;

function device(n: number) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    id: `d${n}`,
    endpoint: `https://push.example/${n}`,
    p256dh: ecdh.getPublicKey('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
}
const encryptedSize = (sub: { endpoint: string; keys: unknown }, payload: string) =>
  realWebPush.generateRequestDetails(sub, payload, { contentEncoding: 'aes128gcm' }).body.length;

const text = (body: string) => ({
  titleEn: 'Sale',
  titleAr: 'تخفيضات',
  bodyEn: body,
  bodyAr: body,
});

describe('push broadcast size', () => {
  beforeEach(() => {
    h.subs = [device(1), device(2), device(3)];
    h.send.mockReset();
    h.send.mockImplementation(async (sub: never, payload: string) => {
      if (encryptedSize(sub, payload) > 4096)
        throw Object.assign(new Error('too large'), { statusCode: 413 });
      return {};
    });
  });

  it('refuses a 700-letter Arabic text with a reason and sends nothing', async () => {
    await expect(pushService.broadcastToStore('s1', text('ع'.repeat(700)))).rejects.toMatchObject({
      statusCode: 422,
      code: 'PUSH_TOO_LONG',
    });
    expect(h.send).not.toHaveBeenCalled();
  });

  it('sends a short Arabic text and reports how many devices got it', async () => {
    h.send.mockRejectedValueOnce(Object.assign(new Error('gone'), { statusCode: 410 }));
    const r = await pushService.broadcastToStore('s1', text('خصم على كل المنتجات النهارده'));
    expect(r).toMatchObject({ recipients: 3, delivered: 2, failed: 1 });
  });

  it('the limit is exact: the longest accepted text arrives, one byte more is refused', async () => {
    const base = { titleEn: 'Sale', titleAr: 'تخفيضات', bodyEn: '', bodyAr: 'خصم' };
    // 4096 bytes after encryption leave 3993 for the message
    const room = 3993 - Buffer.byteLength(JSON.stringify(pushBroadcastMessage(base)));
    const longest = { ...base, bodyEn: 'a'.repeat(room) };
    expect(await pushService.broadcastToStore('s1', longest)).toMatchObject({ delivered: 3 });
    await expect(
      pushService.broadcastToStore('s1', { ...longest, bodyEn: 'a'.repeat(room + 1) })
    ).rejects.toMatchObject({ code: 'PUSH_TOO_LONG' });
  });
});
