/**
 * Sentry EBDA-API-2S (Large HTTP payload, GET /api/v1/stores/*\/billing): the usage listing answered 1000 keys a page, an XML body
 * flagged as large. Each page now asks for USAGE_PAGE_KEYS, and the total key cap stays 50,000.
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ maxKeys: [] as unknown[] }));
vi.mock('@aws-sdk/client-s3', () => ({
  ListObjectsV2Command: class {
    constructor(public input: { MaxKeys?: number }) {}
  },
  S3Client: class {
    async send(cmd: { input: { MaxKeys?: number } }) {
      h.maxKeys.push(cmd.input.MaxKeys);
      return { Contents: [{ Key: 'stores/x/a.webp', Size: 7 }], IsTruncated: false };
    }
  },
}));
vi.mock('@api/lib/lazy-modules', () => ({
  loadS3: async () => await import('@aws-sdk/client-s3'),
  loadS3Presigner: async () => ({}),
}));
vi.mock('@api/config', () => ({
  config: {
    storageEndpoint: 'https://r2.test',
    storageAccessKey: 'k',
    storageSecretKey: 's',
    storageBucket: 'b',
  },
}));

import { StorageService } from '@api/services/storage.service';
import { USAGE_MAX_PAGES, USAGE_PAGE_KEYS } from '@api/lib/storage-usage';

describe('store usage listing page size', () => {
  it('asks R2 for USAGE_PAGE_KEYS (<= 500) keys a page, not 1000', async () => {
    const r = await StorageService.listStoreSizes('11111111-1111-4111-8111-111111111111');
    expect(r.sizes).toEqual([7]);
    expect(h.maxKeys).toEqual([USAGE_PAGE_KEYS]);
    expect(USAGE_PAGE_KEYS).toBeLessThanOrEqual(500);
  });
  it('the cap is still 50,000 keys, so a big store is not under-counted more than before', () => {
    expect(USAGE_PAGE_KEYS * USAGE_MAX_PAGES).toBe(50_000);
  });
});
