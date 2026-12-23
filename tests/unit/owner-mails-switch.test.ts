/** The platform switch of the setup, trial and first-order mails (Ruling LIFE-2): on by default, never "on" when unreadable. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ findUnique: vi.fn(), upsert: vi.fn(), audit: vi.fn() }));
vi.mock('@api/lib/platform-db', () => ({
  requirePlatformDb: async () => ({
    systemSetting: { findUnique: h.findUnique, upsert: h.upsert },
  }),
}));
vi.mock('@api/lib/platform-scope', () => ({
  withPlatformUser: (_u: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  auditLog: h.audit,
}));

import {
  getOwnerMailsSwitch,
  updateOwnerMailsSwitch,
} from '@api/services/owner-mails-switch.service';

const KEY = 'lifecycle.owner_mails';
const admin = { userId: 'admin-1' };

beforeEach(() => {
  vi.resetAllMocks();
  h.findUnique.mockResolvedValue(null);
});

describe('the switch of the owner mails', () => {
  it('no row is on; a stored value is returned', async () => {
    expect(await getOwnerMailsSwitch()).toEqual({ enabled: true });
    expect(h.findUnique.mock.calls[0]![0].where).toEqual({ key: KEY });
    h.findUnique.mockResolvedValue({ value: { enabled: false } });
    expect(await getOwnerMailsSwitch()).toEqual({ enabled: false });
  });

  it.each([[null], ['off'], [{}], [{ enabled: 'false' }]])(
    'a row that does not parse (%j) throws, it is never taken for on',
    async value => {
      h.findUnique.mockResolvedValue({ value });
      await expect(getOwnerMailsSwitch()).rejects.toThrow();
    }
  );

  it('a change is stored and recorded with the value before and after', async () => {
    expect(await updateOwnerMailsSwitch({ enabled: false }, admin)).toEqual({ enabled: false });
    expect(h.upsert.mock.calls[0]![0]).toMatchObject({
      where: { key: KEY },
      update: { value: { enabled: false } },
    });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'owner_mails.updated',
        userId: 'admin-1',
        resourceId: KEY,
        details: { from: { enabled: true }, to: { enabled: false } },
      })
    );
  });

  it('anything but a plain yes or no is refused', async () => {
    await expect(updateOwnerMailsSwitch({ enabled: 'no' }, admin)).rejects.toThrow();
    await expect(updateOwnerMailsSwitch({}, admin)).rejects.toThrow();
    expect(h.upsert).not.toHaveBeenCalled();
  });
});
