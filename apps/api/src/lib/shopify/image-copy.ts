import { createHash } from 'node:crypto';
import { IMAGE_UPLOAD_MAX_BYTES } from '@ebda/shared';
import { FetchLimitError, safeFetchBounded } from '../safe-fetch';
import { IMAGE_EXT, renameByKind, sniffImage } from '../upload-sniff';
import { StorageService } from '../../services/storage.service';
import { assertStorageRoom } from '../../services/plan-limit.service';
import { enforceMaxDimensions } from '../../services/image-resize.service';
import { generateImageVariants } from '../../services/image-variants.service';
import { IMPORTER_USER_AGENT } from './client';
import { assertImporterUrl } from './url-rules';

/**
 * Copy ONE source image into the merchant's own storage: never hotlinked, because the source store goes away when the merchant
 * cancels it. Same checks as the image upload route: byte cap while streaming, content sniffed from the BYTES (svg and anything
 * that is not jpeg/png/webp/gif is refused), storage quota reserved first, stored under the sniffed type, variants generated.
 * A failure is an `ImageCopyError` with a code; the caller skips that image, never the product.
 */
type ImageCopyFailure =
  | 'IMAGE_FETCH_FAILED'
  | 'IMAGE_TOO_LARGE'
  | 'IMAGE_NOT_AN_IMAGE'
  | 'IMAGE_QUOTA'
  | 'IMAGE_STORE_FAILED';

export class ImageCopyError extends Error {
  /** `bytesRead`: what this attempt pulled over the network, whatever the outcome (the caller charges it to the job's byte budget). */
  constructor(
    readonly code: ImageCopyFailure,
    readonly bytesRead = 0
  ) {
    super(code);
  }
}

/**
 * Only the plan's own limit error means a full store. Any other failure of the quota check (a database or Durable Object error) is
 * NOT "the store is full": calling it that would stop the whole import with STORAGE_FULL on a passing fault. It is reported as a
 * failed copy of this image (IMAGE_STORE_FAILED), which the caller counts and flags.
 */
function quotaFailure(err: unknown, bytesRead: number): ImageCopyError {
  return (err as { code?: string })?.code === 'PLAN_LIMIT_REACHED'
    ? new ImageCopyError('IMAGE_QUOTA', bytesRead)
    : new ImageCopyError('IMAGE_STORE_FAILED', bytesRead);
}

interface CopiedImage {
  url: string;
  key: string;
  bytes: number;
  sha256: string;
}

export async function copyImageToStore(
  storeId: string,
  src: string,
  opts: { maxBytes?: number } = {}
): Promise<CopiedImage> {
  // Room in the store's storage BEFORE the download (one byte probe, released at once): a full store downloads nothing more.
  // The real size is reserved again after the bytes are in.
  try {
    (await assertStorageRoom(storeId, 1)).release();
  } catch (err) {
    throw quotaFailure(err, 0);
  }
  let buf: Buffer;
  const cap = Math.min(
    IMAGE_UPLOAD_MAX_BYTES,
    Math.max(1, opts.maxBytes ?? IMAGE_UPLOAD_MAX_BYTES)
  );
  try {
    const r = await safeFetchBounded(
      src,
      {
        maxBytes: cap,
        timeoutMs: 15_000,
        assertUrl: assertImporterUrl, // default port, never our own host: on the image URL and on every redirect hop
      },
      { headers: { 'user-agent': IMPORTER_USER_AGENT, accept: 'image/*' } }
    );
    if (r.status < 200 || r.status >= 300)
      throw new ImageCopyError('IMAGE_FETCH_FAILED', r.body.byteLength);
    buf = Buffer.from(r.body);
  } catch (err) {
    if (err instanceof ImageCopyError) throw err;
    if (err instanceof FetchLimitError && err.code === 'BODY_TOO_LARGE') {
      throw new ImageCopyError('IMAGE_TOO_LARGE', cap);
    }
    // FAIL CLOSED: a timeout, or any error once the connection is open (a reset in the middle of the body), may have pulled up
    // to `cap` bytes: charge all of it, so a server that sends most of an image and then stalls cannot be read again for free.
    // Only a refusal before any connection (the SSRF / DNS checks) is known to have read nothing.
    const refusedBeforeConnect = err instanceof Error && /^SSRF_BLOCKED/.test(err.message);
    throw new ImageCopyError('IMAGE_FETCH_FAILED', refusedBeforeConnect ? 0 : cap);
  }
  const kind = sniffImage(buf);
  if (!kind) throw new ImageCopyError('IMAGE_NOT_AN_IMAGE', buf.length);

  let reservation: Awaited<ReturnType<typeof assertStorageRoom>>;
  try {
    reservation = await assertStorageRoom(storeId, buf.length);
  } catch (err) {
    throw quotaFailure(err, buf.length);
  }
  try {
    const stored = await enforceMaxDimensions(buf);
    const storedKind = sniffImage(stored) ?? kind;
    const name =
      (new URL(src).pathname.split('/').pop() || 'image')
        .replace(/[^A-Za-z0-9._-]/g, '')
        .slice(0, 80) || 'image';
    const uploaded = await StorageService.upload(
      stored,
      renameByKind(name, IMAGE_EXT[storedKind], 'image'),
      { folder: 'products', storeId }
    );
    await generateImageVariants(uploaded.key, stored);
    return {
      url: uploaded.url,
      key: uploaded.key,
      bytes: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex'),
    };
  } catch (err) {
    reservation.release();
    if (err instanceof ImageCopyError) throw err;
    throw new ImageCopyError('IMAGE_STORE_FAILED', buf.length);
  }
}
