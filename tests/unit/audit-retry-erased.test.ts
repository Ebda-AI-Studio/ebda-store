/**
 * A shop-log row that waited on the retry queue must not bring an erased person's address or browser back. Staff erasure
 * leaves a tombstone on the platform (the row is written without them); a shopper's is known to the store itself (the store
 * is asked to clean the row right after it lands).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  erased: new Set<string>(),
  created: [] as Array<Record<string, unknown>>,
  scrubbed: [] as string[],
  scrubFails: false,
}));

vi.mock('../../apps/api/src/cf/bindings', () => ({
  cfBindings: () => ({ PLATFORM_DB: {} }),
  cfWaitUntil: () => undefined,
}));
vi.mock('../../apps/api/src/services/platform/billing-d1', () => ({
  d1All: async (_sql: string, _action: string, userId: string) =>
    h.erased.has(userId) ? [{ x: 1 }] : [],
  d1Run: async () => 0,
}));
vi.mock('../../apps/api/src/services/platform/cutover', () => ({
  auditStoreLessOnD1: async () => true,
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({ sendAlert: async () => undefined }));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeWritesToDo: async () => true,
  storeWriter: async () => ({
    auditLog: {
      create: async (a: { data: Record<string, unknown> }) => void h.created.push(a.data),
    },
    $proc: async () => undefined,
  }),
  storeRepo: async () => ({
    money: {
      scrubErasedShopperLog: async ({ userId }: { userId: string }) => {
        if (h.scrubFails) throw new Error('store busy');
        h.scrubbed.push(userId);
      },
    },
  }),
}));

import { applyAuditRetry, type AuditRow } from '../../apps/api/src/services/audit-sink';

const row: AuditRow = {
  id: 'r1',
  createdAt: 1,
  action: 'order.cancelled_by_customer',
  userId: 'u1',
  storeId: 's1',
  resourceType: 'order',
  details: { newStatus: 'cancelled', email: 'a@x.co' },
  ip: '192.0.2.7',
  userAgent: 'UA',
};
const replay = () =>
  applyAuditRetry(
    { kind: 'audit-write-retry', row, only: ['do'] },
    { pgInsert: async () => undefined }
  );

describe('a replayed shop-log row', () => {
  beforeEach(() => {
    h.erased.clear();
    h.created.length = 0;
    h.scrubbed.length = 0;
    h.scrubFails = false;
  });

  it('is written without address, browser or identifiers when the person was erased meanwhile', async () => {
    h.erased.add('u1');
    expect(await replay()).toBe('done');
    expect(h.created[0]).toMatchObject({ userId: null, ipAddress: null, userAgent: null });
    expect(h.created[0].details).not.toHaveProperty('email');
  });

  it('asks the store to clean the row once it has landed', async () => {
    expect(await replay()).toBe('done');
    expect(h.scrubbed).toEqual(['u1']);
  });

  it('is delivered again when the store could not be asked', async () => {
    h.scrubFails = true;
    expect(await replay()).toBe('retry');
  });
});
