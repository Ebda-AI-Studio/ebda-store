import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  rows: [] as Array<{ provider: string }>,
  fail: false,
  args: [] as unknown[],
}));
vi.mock('@ebda/database', () => ({
  prisma: {
    providerVerificationEvent: {
      // a plain function, not vi.fn(): a mocked rejection is reported as unhandled even when the code under test catches it
      groupBy: async (arg: unknown) => {
        h.args.push(arg);
        if (h.fail) throw new Error('db down');
        return h.rows;
      },
    },
  },
  withStore: vi.fn(),
}));
vi.mock('../../lib/repo-factory', () => ({ storeDb: vi.fn() }));
vi.mock('../../lib/store-scoped-read', () => ({ readInStoreContext: vi.fn() }));
vi.mock('../../lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('../../services/alerts.service', () => ({ sendAlert: vi.fn() }));
vi.mock('../../services/provider-claims', () => ({ flipProviderReady: vi.fn() }));
vi.mock('../../lib/after-tenant-commit', () => ({ deferAfterTenantCommit: vi.fn() }));

import { provenLiveProviders } from '../../services/provider-verification.service';

describe("provenLiveProviders (the store's own first real order, read back per store)", () => {
  beforeEach(() => {
    h.rows = [];
    h.fail = false;
    h.args = [];
  });

  it("reads only THIS store's counted (live, settled, ok) events", async () => {
    h.rows = [{ provider: 'bosta' }];
    const set = await provenLiveProviders('store-a');
    expect([...set]).toEqual(['bosta']);
    expect((h.args[0] as { where: unknown }).where).toEqual({
      sourceStoreId: 'store-a',
      counted: true,
    });
  });
  it('a read failure is "not proven", never a throw', async () => {
    h.fail = true;
    expect((await provenLiveProviders('store-a')).size).toBe(0);
  });
});
