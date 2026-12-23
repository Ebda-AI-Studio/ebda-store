// @repo-wide-guard
/**
 * LEGAL-STOP-1223: until the keep-proof work lands, approved payment pictures are kept and no shop deletion runs.
 * The last block is the guard: a new way to delete a payment picture, or a new caller of a shop deletion, fails here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  status: 'approved',
  held: true,
  onDo: true,
  row: { status: 'approved', storageKey: 'k/pg', imageDeletedAt: null },
  alert: vi.fn(async (_a: unknown) => undefined),
  deps: undefined as unknown,
  deletePrivate: vi.fn(async (_key: string) => undefined),
  recorded: vi.fn(async () => undefined),
}));
vi.mock('@api/lib/repo-factory', async orig => ({
  ...(await orig<object>()),
  storeMoney: async () =>
    h.onDo
      ? {
          receiptGet: async () => ({ status: h.status, storageKey: 'k/1', imageDeletedAt: null }),
          receiptImageDeleted: h.recorded,
        }
      : null,
}));
vi.mock('@ebda/database', async orig => ({
  ...(await orig<object>()),
  withStore: async (_s: string, fn: () => unknown) => fn(),
  prisma: {
    instapayReceipt: { findUnique: async () => h.row, updateMany: h.recorded },
  },
}));
vi.mock('@api/config/store-deletion-hold', () => ({ storeDeletionHeld: () => h.held }));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: h.alert }));
vi.mock('@api/services/store-deletion.wiring', () => ({ productionDeletionDeps: () => h.deps }));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { createFunction: (opts: unknown, fn: unknown) => ({ opts, fn }), send: vi.fn() },
}));

const { StorageService } = await import('@api/services/storage.service');
const { InstapayReceiptService } =
  await import('@api/services/payment-providers/instapay-receipt.service');
const { StoreService } = await import('@api/services/store.service');
const { executeStoreDeletion } = await import('@api/services/store-deletion.service');
const { storeDeletionExecute } = await import('@api/lib/inngest/functions/store-deletion-execute');

beforeEach(() => {
  h.held = true;
  h.onDo = true;
  h.alert.mockClear();
  h.recorded.mockClear();
  h.deletePrivate.mockClear();
  vi.spyOn(StorageService, 'deletePrivate').mockImplementation(h.deletePrivate);
});

describe('payment pictures', () => {
  it.each(['approved', 'voided', 'draft', 'submitted', 'rejected', 'something-new'])(
    'a %s receipt keeps its picture',
    async s => {
      h.status = s;
      expect(await InstapayReceiptService.deleteImage('s1', 'r1')).toBe(false);
      await InstapayReceiptService.deleteImages('s1', ['r1']);
      expect(h.deletePrivate).not.toHaveBeenCalled();
      expect(h.recorded).not.toHaveBeenCalled();
    }
  );
  it('an approval that lands during a sweep loses nothing: what can be approved is never deleted', async () => {
    h.status = 'submitted';
    expect(await InstapayReceiptService.deleteImage('s1', 'r1')).toBe(false);
    h.status = 'approved';
    expect(await InstapayReceiptService.deleteImage('s1', 'r1')).toBe(false);
    expect(h.deletePrivate).not.toHaveBeenCalled();
  });
  it('the Postgres branch refuses an approved receipt too', async () => {
    h.onDo = false;
    expect(await InstapayReceiptService.deleteImage('s1', 'r1')).toBe(false);
    expect(h.deletePrivate).not.toHaveBeenCalled();
  });
});

describe('shop deletion is on hold', () => {
  const request = {
    id: 'req-1',
    state: 'pending',
    requestedBy: 'owner-1',
    executeAfter: new Date(0).toISOString(),
  };
  function deps(marker: unknown) {
    return {
      now: () => Date.now(),
      erasure: {
        read: vi.fn(async () => marker),
        deleteCommitted: vi.fn(async () => marker !== null),
        begin: vi.fn(),
        resume: vi.fn(),
        complete: vi.fn(),
      },
      loadStore: vi.fn(async () => ({
        id: 's1',
        name: 'S',
        slug: 's',
        ownerId: 'owner-1',
        deletionRequest: request,
      })),
      transition: vi.fn(async () => true),
      audit: vi.fn(async () => undefined),
      deleteStore: vi.fn(),
      notifyOwner: vi.fn(),
    };
  }
  const input = { storeId: 's1', requestId: 'req-1' };

  it('a due owner request deletes nothing and stays pending, so it can be cancelled', async () => {
    const d = deps(null);
    const out = await executeStoreDeletion(input, d as never);
    expect(out).toMatchObject({
      outcome: 'blocked',
      reasons: [{ code: 'STORE_DELETION_ON_HOLD' }],
    });
    expect(d.erasure.begin).not.toHaveBeenCalled();
    expect(d.deleteStore).not.toHaveBeenCalled();
    expect(d.transition).toHaveBeenCalledTimes(1);
    expect(d.transition).toHaveBeenCalledWith(
      's1',
      { id: 'req-1', state: 'pending' },
      expect.objectContaining({ state: 'pending' })
    );
  });

  it('a request held once does not run after the hold is lifted', async () => {
    h.held = false;
    const d = deps(null);
    d.loadStore.mockResolvedValue({
      id: 's1',
      name: 'S',
      slug: 's',
      ownerId: 'owner-1',
      deletionRequest: { ...request, heldAt: new Date(0).toISOString() },
    } as never);
    expect((await executeStoreDeletion(input, d as never)).outcome).toBe('blocked');
    expect(d.deleteStore).not.toHaveBeenCalled();
  });

  it('the job ends on a held request: no daily loop, no 30-day alarm, nothing to wake it', async () => {
    h.deps = deps(null);
    const step = {
      sleepUntil: vi.fn(),
      sleep: vi.fn(),
      run: (_id: string, fn: () => unknown) => fn(),
    };
    const job = storeDeletionExecute as unknown as { fn: (a: unknown) => Promise<unknown> };
    const event = { name: 'e', data: { ...input, executeAfter: request.executeAfter } };
    await expect(job.fn({ event, step })).resolves.toEqual({ outcome: 'held' });
    expect(step.sleep).not.toHaveBeenCalled();
    expect(h.alert).toHaveBeenCalledWith(expect.objectContaining({ level: 'info' }));
  });

  it('the hold itself is on', async () => {
    const real = await vi.importActual<{ storeDeletionHeld: () => boolean }>(
      '@api/config/store-deletion-hold'
    );
    expect(real.storeDeletionHeld()).toBe(true);
  });

  it('a half-finished erasure is not resumed and its marker stays open', async () => {
    const d = deps({ storeId: 's1', requestId: 'req-1', requestedBy: 'owner-1', state: 'pending' });
    const out = await executeStoreDeletion(input, d as never);
    expect(out.outcome).toBe('blocked');
    expect(d.erasure.resume).not.toHaveBeenCalled();
    expect(d.erasure.complete).not.toHaveBeenCalled();
    expect(d.transition).not.toHaveBeenCalled();
  });

  it('a super admin delete is refused before anything is read', async () => {
    await expect(StoreService.delete('s1', 'admin-1')).rejects.toMatchObject({
      statusCode: 409,
      code: 'STORE_DELETION_ON_HOLD',
    });
  });
});

describe('guard', () => {
  const root = path.resolve(__dirname, '../..');
  const sources = (dir: string): string[] =>
    fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(e => {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(p);
      return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
    });
  const counts = (re: RegExp) =>
    Object.fromEntries(
      [...sources('apps/api/src'), ...sources('packages/repo/src')]
        .map(f => [f, fs.readFileSync(path.join(root, f), 'utf8').match(re)?.length ?? 0] as const)
        .filter(([, n]) => n > 0)
    );

  // Before raising a number or adding a file: make sure it cannot delete an approved payment picture or delete a shop.
  it('private files are deleted only from the known places', () => {
    expect(counts(/\.deletePrivate\(/g)).toEqual({
      'apps/api/src/lib/catalogue/process-file.ts': 1,
      'apps/api/src/lib/closed-store-purge-adapters.ts': 1, // closed-store purge, switched off
      'apps/api/src/lib/store-proof-files.ts': 1, // the same switched-off purge
      'apps/api/src/lib/tax-change-purge.ts': 1,
      'apps/api/src/services/billing/account.service.ts': 1, // a claim that was never written
      'apps/api/src/services/catalog-import.service.ts': 2,
      'apps/api/src/services/payment-providers/instapay-receipt.service.ts': 4, // 2 failed uploads, deleteImage
      'apps/api/src/services/payment-providers/instapay.service.ts': 3, // refund proof that was never recorded
      'apps/api/src/services/tax-change.service.ts': 1,
      'apps/api/src/services/tax-profile.service.ts': 2,
    });
  });
  it('a shop is deleted only from the known places', () => {
    expect(counts(/(StoreService\.delete\(|anonymiseDeletedStore\()/g)).toEqual({
      'apps/api/src/lib/store-delete-post-commit.ts': 1, // the definition
      'apps/api/src/routes/store.routes.ts': 1, // super admin, refused inside delete
      'apps/api/src/services/store-deletion.wiring.ts': 2, // owner job, stopped in executeStoreDeletion
      'apps/api/src/services/store.service.ts': 1, // inside delete, after the hold
    });
  });
});
