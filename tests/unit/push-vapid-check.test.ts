/**
 * The push keys are checked when the Worker starts without loading `web-push`: bad or missing keys read as not configured, so no
 * merchant is told that web push works. The check must agree with what the library itself would refuse. All keys are made up here.
 */
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  config: { vapidPublicKey: '', vapidPrivateKey: '', vapidSubject: '' },
  loadWebPush: vi.fn(),
}));

vi.mock('@api/config', () => ({ config: h.config }));
vi.mock('@api/lib/lazy-modules', () => ({ loadWebPush: h.loadWebPush }));
vi.mock('@api/lib/analytics-backend', () => ({
  analyticsRead: vi.fn(),
  analyticsWrite: async () => undefined,
}));
vi.mock('@ebda/database', () => ({
  currentStoreId: () => 's1',
  prisma: {},
  withStore: vi.fn(),
  runInTenantContext: vi.fn(),
}));
vi.mock('@api/lib/jobs/store-db', () => ({
  withStoreRw: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({
      pushSubscription: {
        findMany: async () => [{ id: 'd1', endpoint: 'https://push.test/1', p256dh: '', auth: '' }],
      },
    }),
}));
vi.mock('@api/services/notification-config.service', () => ({
  notificationConfigService: { getConfig: async () => ({ enabled: true }) },
}));
vi.mock('@api/lib/store-operational', () => ({ assertStoreOperational: vi.fn() }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const PUBLIC = Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url');
const PRIVATE = randomBytes(32).toString('base64url');
const SUBJECT = 'mailto:push@example.test';

const CASES: Array<[string, boolean, string, string, string]> = [
  ['a good key pair', true, SUBJECT, PUBLIC, PRIVATE],
  ['an https subject', true, 'https://example.test', PUBLIC, PRIVATE],
  ['no public key', false, SUBJECT, '', PRIVATE],
  ['no private key', false, SUBJECT, PUBLIC, ''],
  ['a short public key', false, SUBJECT, PUBLIC.slice(0, 40), PRIVATE],
  ['a short private key', false, SUBJECT, PUBLIC, PRIVATE.slice(0, 20)],
  ['a padded public key', false, SUBJECT, `${PUBLIC}=`, PRIVATE],
  ['swapped keys', false, SUBJECT, PRIVATE, PUBLIC],
  ['a subject that is not a URL', false, 'push@example.test', PUBLIC, PRIVATE],
  ['an http subject', false, 'http://example.test', PUBLIC, PRIVATE],
];

beforeEach(() => {
  vi.resetModules();
  h.loadWebPush.mockReset();
});

it('a failed load fails that send; the next one loads again and later sends reuse it', async () => {
  Object.assign(h.config, {
    vapidSubject: SUBJECT,
    vapidPublicKey: PUBLIC,
    vapidPrivateKey: PRIVATE,
  });
  h.loadWebPush.mockRejectedValueOnce(new Error('load failed')).mockResolvedValue({
    setVapidDetails: () => undefined,
    sendNotification: async () => ({}),
  });
  const { pushService } = await import('@api/services/push.service');
  const text = { titleEn: 'Sale', titleAr: 'تخفيضات', bodyEn: 'Today', bodyAr: 'النهارده' };
  const send = () => pushService.broadcastToStore('s1', text);

  await expect(send()).rejects.toThrow('load failed');
  expect(await send()).toMatchObject({ delivered: 1 });
  expect(await send()).toMatchObject({ delivered: 1 });
  expect(h.loadWebPush).toHaveBeenCalledTimes(2);
});

describe.each(CASES)('push details: %s', (_name, good, subject, publicKey, privateKey) => {
  it(`is ${good ? '' : 'not '}configured, without loading the library`, async () => {
    Object.assign(h.config, {
      vapidSubject: subject,
      vapidPublicKey: publicKey,
      vapidPrivateKey: privateKey,
    });
    const { pushService } = await import('@api/services/push.service');
    expect(pushService.isConfigured()).toBe(good);
    expect(h.loadWebPush).not.toHaveBeenCalled();
  });

  it('matches what web-push itself accepts', async () => {
    const mod = await vi.importActual<Record<string, unknown>>('web-push');
    const webpush = (mod.default ?? mod) as typeof import('web-push');
    const set = () => webpush.setVapidDetails(subject, publicKey, privateKey);
    if (good) expect(set).not.toThrow();
    else expect(set).toThrow();
  });
});
