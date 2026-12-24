/** A rejected transfer picture is never deleted: the order may be confirmed afterwards, or the transfer refunded. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ onDo: true, record: vi.fn(async () => undefined) }));
vi.mock('@api/lib/repo-factory', async orig => ({
  ...(await orig<object>()),
  storeMoney: async () =>
    h.onDo
      ? {
          receiptGet: async () => ({ status: 'rejected', storageKey: 'k/1', imageDeletedAt: null }),
          receiptImageDeleted: h.record,
        }
      : null,
}));
vi.mock('@ebda/database', async orig => ({
  ...(await orig<object>()),
  withStore: async (_s: string, fn: () => unknown) => fn(),
  prisma: {
    instapayReceipt: {
      findUnique: async () => ({ status: 'rejected', storageKey: 'k/pg', imageDeletedAt: null }),
      updateMany: h.record,
    },
  },
}));

const { StorageService } = await import('@api/services/storage.service');
const { InstapayReceiptService } =
  await import('@api/services/payment-providers/instapay-receipt.service');

const remove = vi.fn(async (_key: string) => undefined);
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(StorageService, 'deletePrivate').mockImplementation(remove);
});

describe('a rejected transfer picture', () => {
  it.each([true, false])('is kept, whoever asks (on the DO: %s)', async onDo => {
    h.onDo = onDo;
    await expect(InstapayReceiptService.deleteImage('s1', 'r1')).resolves.toBe(false);
    await InstapayReceiptService.deleteImages('s1', ['r1']);
    expect(remove).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });
});

describe('after the payer details are locked', () => {
  const scope = { kind: 'order' as const, orderId: 'o1' };
  const open = (personalScrubbedAt: Date | null) => {
    vi.spyOn(InstapayReceiptService, 'get').mockResolvedValue({
      storageKey: 'k/1',
      mimeType: 'image/png',
      imageDeletedAt: null,
      personalScrubbedAt,
    } as never);
    return InstapayReceiptService.readImage('s1', 'r1', scope);
  };
  const read = vi.fn(async () => ({ body: Buffer.from('x') }));
  beforeEach(() => {
    vi.spyOn(StorageService, 'getPrivate').mockImplementation(read as never);
  });

  it('nobody opens a marked rejected picture, and storage is not read', async () => {
    await expect(open(new Date())).rejects.toMatchObject({
      statusCode: 403,
      code: 'RECEIPT_IMAGE_LOCKED',
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('an unmarked one still opens', async () => {
    await expect(open(null)).resolves.toMatchObject({ mimeType: 'image/png' });
  });
});
