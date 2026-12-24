/**
 * M-003 / M-025: a receipt whose screenshot was deleted under the old policy still answers the approver's image read with
 * 410 RECEIPT_IMAGE_DELETED, and the money fields stay. Ported from tests/integration/instapay-receipt-retention.test.ts
 * (the Postgres file, M11 register row 1083).
 *
 * The policy changed on main: no status deletes a screenshot any more, so `deleteImage` refuses for every one of them
 * (the sweep rules are in apps/api/workers-do/instapay-receipt-retention.test.ts). The 410 path is still reachable for the
 * rows deleted before that change, which is what the first block holds.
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

describe('deleteImage on a Durable Object store (no status deletes the screenshot any more)', () => {
  it('refuses for every status, deletes no object and records nothing', async () => {
    const del = vi.spyOn(StorageService, 'deletePrivate');
    for (const status of ['approved', 'rejected', 'submitted', 'draft', 'voided']) {
      money.receiptGet.mockResolvedValueOnce({ ...base, imageDeletedAt: null, status });
      expect(await InstapayReceiptService.deleteImage(STORE, 'r1'), status).toBe(false);
    }
    expect(del).not.toHaveBeenCalled();
    expect(money.receiptImageDeleted).not.toHaveBeenCalled();
  });

  it('an image already recorded as deleted is refused too', async () => {
    money.receiptGet.mockResolvedValueOnce({ ...base, imageDeletedAt: 1, status: 'approved' });
    expect(await InstapayReceiptService.deleteImage(STORE, 'r1')).toBe(false);
  });
});
