/**
 * M-003 / M-025: once a receipt screenshot is deleted (on approval, or by the retention sweep) the approver's image read answers
 * 410 RECEIPT_IMAGE_DELETED and the money fields stay. Ported from tests/integration/instapay-receipt-retention.test.ts (the
 * Postgres file, M11 register row 1083); the sweep rules themselves are in apps/api/workers-do/instapay-receipt-retention.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const money = vi.hoisted(() => ({
  receiptGet: vi.fn(),
  receiptImageDeleted: vi.fn(),
}));
vi.mock('@api/lib/repo-factory', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/lib/repo-factory')>();
  return { ...actual, storeMoney: vi.fn(async () => money) };
});

import { InstapayReceiptService } from '@api/services/payment-providers/instapay-receipt.service';
import { StorageService } from '@api/services/storage.service';

const STORE = 'store-1';
const base = { storageKey: 'stores/store-1/instapay-receipts/a.png', mimeType: 'image/png' };

beforeEach(() => {
  money.receiptGet.mockReset();
  money.receiptImageDeleted.mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe('receipt image after the screenshot is deleted', () => {
  it('a viewer gets 410 RECEIPT_IMAGE_DELETED once the image is gone, and the bytes are never fetched', async () => {
    vi.spyOn(InstapayReceiptService, 'get').mockResolvedValue({
      ...base,
      imageDeletedAt: new Date(),
    } as never);
    const read = vi.spyOn(StorageService, 'getPrivate');
    await expect(
      InstapayReceiptService.readImage(STORE, 'r1', { kind: 'order', orderId: 'o1' })
    ).rejects.toMatchObject({ statusCode: 410, code: 'RECEIPT_IMAGE_DELETED' });
    expect(read).not.toHaveBeenCalled();
  });

  it('while the image is stored the approver gets the bytes', async () => {
    vi.spyOn(InstapayReceiptService, 'get').mockResolvedValue({
      ...base,
      imageDeletedAt: null,
    } as never);
    vi.spyOn(StorageService, 'getPrivate').mockResolvedValue({ body: Buffer.from('png') } as never);
    const out = await InstapayReceiptService.readImage(STORE, 'r1', {
      kind: 'order',
      orderId: 'o1',
    });
    expect(out.mimeType).toBe('image/png');
    expect(out.body.toString()).toBe('png');
  });
});

describe('deleteImage on a Durable Object store (approval deletes the screenshot)', () => {
  it('deletes the object and records it once; a second call deletes nothing more', async () => {
    const del = vi.spyOn(StorageService, 'deletePrivate').mockResolvedValue(undefined as never);
    money.receiptGet.mockResolvedValueOnce({ ...base, imageDeletedAt: null });
    expect(await InstapayReceiptService.deleteImage(STORE, 'r1')).toBe(true);
    expect(del).toHaveBeenCalledWith(base.storageKey);
    expect(money.receiptImageDeleted).toHaveBeenCalledWith({ receiptId: 'r1' });

    money.receiptGet.mockResolvedValueOnce({ ...base, imageDeletedAt: 1 });
    expect(await InstapayReceiptService.deleteImage(STORE, 'r1')).toBe(false);
    expect(del).toHaveBeenCalledTimes(1);
    expect(money.receiptImageDeleted).toHaveBeenCalledTimes(1);
  });

  it('a failed object delete never throws and records nothing, so the sweep retries it', async () => {
    vi.spyOn(StorageService, 'deletePrivate').mockRejectedValue(new Error('r2 down'));
    money.receiptGet.mockResolvedValue({ ...base, imageDeletedAt: null });
    expect(await InstapayReceiptService.deleteImage(STORE, 'r1')).toBe(false);
    expect(money.receiptImageDeleted).not.toHaveBeenCalled();
  });
});
