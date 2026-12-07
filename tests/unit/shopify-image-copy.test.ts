import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakePng } from '../helpers/png-fixtures';

const h = vi.hoisted(() => ({
  upload: vi.fn(),
  variants: vi.fn(async () => undefined),
  reserve: vi.fn(),
  release: vi.fn(),
}));
vi.mock('@api/services/storage.service', () => ({ StorageService: { upload: h.upload } }));
vi.mock('@api/services/image-variants.service', () => ({ generateImageVariants: h.variants }));
vi.mock('@api/services/image-resize.service', () => ({
  enforceMaxDimensions: async (b: Buffer) => b,
}));
vi.mock('@api/services/plan-limit.service', () => ({ assertStorageRoom: h.reserve }));

import { setHostResolver } from '@api/lib/safe-fetch';
import { copyImageToStore, ImageCopyError } from '@api/lib/shopify/image-copy';

const STORE = '09b5dbd1-1774-49b5-b781-e06d0ee7b0fe';
let prev: ReturnType<typeof setHostResolver>;
const serve = (body: BodyInit | null, init: ResponseInit = {}) =>
  vi.stubGlobal('fetch', async () => new Response(body, { status: 200, ...init }));
const code = async (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof ImageCopyError ? e.code : `other:${String(e)}`)
  );

beforeEach(() => {
  vi.clearAllMocks();
  prev = setHostResolver(async () => [{ address: '93.184.216.34' }]);
  h.reserve.mockResolvedValue({ release: h.release });
  h.upload.mockImplementation(async (buf: Buffer, name: string) => ({
    key: `stores/${STORE}/products/${name}`,
    url: `https://r2.example.com/stores/${STORE}/products/${name}`,
    size: buf.length,
    contentType: 'image/png',
  }));
});
afterEach(() => {
  setHostResolver(prev);
  vi.unstubAllGlobals();
});

describe('copyImageToStore', () => {
  it('stores a real image under the store, named by the sniffed type, with variants; returns OUR url', async () => {
    serve(fakePng(10, 10), { headers: { 'content-type': 'image/png' } });
    const r = await copyImageToStore(STORE, 'https://cdn.example.com/s/files/a%20b.png?v=1');
    expect(r.url).toMatch(/^https:\/\/r2\.example\.com\/stores\//);
    expect(h.upload).toHaveBeenCalledWith(expect.any(Buffer), expect.stringMatching(/\.png$/), {
      folder: 'products',
      storeId: STORE,
    });
    expect(h.variants).toHaveBeenCalledTimes(1);
  });

  it('refuses svg, html and corrupt bytes whatever the server says they are', async () => {
    serve('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>', {
      headers: { 'content-type': 'image/png' },
    });
    expect(await code(copyImageToStore(STORE, 'https://cdn.example.com/a.png'))).toBe(
      'IMAGE_NOT_AN_IMAGE'
    );
    serve(Buffer.from('not an image at all'), { headers: { 'content-type': 'image/jpeg' } });
    expect(await code(copyImageToStore(STORE, 'https://cdn.example.com/a.jpg'))).toBe(
      'IMAGE_NOT_AN_IMAGE'
    );
    expect(h.upload).not.toHaveBeenCalled();
  });

  it('refuses an image over 10 MB while streaming', async () => {
    serve(new Uint8Array(11 * 1024 * 1024), { headers: { 'content-type': 'image/png' } });
    expect(await code(copyImageToStore(STORE, 'https://cdn.example.com/big.png'))).toBe(
      'IMAGE_TOO_LARGE'
    );
  });

  it('a 404, a private address and an http URL are fetch failures; nothing is stored', async () => {
    serve('nope', { status: 404 });
    expect(await code(copyImageToStore(STORE, 'https://cdn.example.com/missing.png'))).toBe(
      'IMAGE_FETCH_FAILED'
    );
    setHostResolver(async () => [{ address: '10.0.0.5' }]);
    expect(await code(copyImageToStore(STORE, 'https://cdn.example.com/a.png'))).toBe(
      'IMAGE_FETCH_FAILED'
    );
    expect(await code(copyImageToStore(STORE, 'http://cdn.example.com/a.png'))).toBe(
      'IMAGE_FETCH_FAILED'
    );
    expect(h.upload).not.toHaveBeenCalled();
  });

  it('a store out of storage room keeps the product and skips the image (IMAGE_QUOTA); a failed upload gives the reservation back', async () => {
    serve(fakePng(10, 10), { headers: { 'content-type': 'image/png' } });
    h.reserve.mockRejectedValueOnce(new Error('limit'));
    const spy = vi.fn(globalThis.fetch);
    vi.stubGlobal('fetch', spy);
    expect(await code(copyImageToStore(STORE, 'https://cdn.example.com/a.png'))).toBe(
      'IMAGE_QUOTA'
    );
    // a full store is refused BEFORE the download (the one-byte probe), so nothing was fetched
    expect(spy).not.toHaveBeenCalled();
    serve(fakePng(10, 10), { headers: { 'content-type': 'image/png' } });
    h.upload.mockRejectedValueOnce(new Error('r2 down'));
    expect(await code(copyImageToStore(STORE, 'https://cdn.example.com/a.png'))).toBe(
      'IMAGE_STORE_FAILED'
    );
    // the probe's release + the failed upload's release
    expect(h.release).toHaveBeenCalledTimes(2);
  });
});
