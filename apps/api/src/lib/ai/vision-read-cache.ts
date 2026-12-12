/**
 * One Workers AI vision call per (image, model, prompt).
 *
 * The two vision readers (`instapay-receipt-reader.ts`, `tax-document-reader.ts`) each called a vision model once per
 * upload with no cache, so a payer who re-uploads the same screenshot, a caller that retries, or two receipt rows filed
 * from one picture paid for the same read twice. The answer depends on exactly three things - the image bytes, the model
 * id and the prompt - and the receipt prompt also carries the store's expected receivers, so those three plus the store
 * are the key and nothing else is: a store whose receivers changed gets its own key, and a receiver yes / no is never
 * reused across stores.
 *
 * WHAT IS STORED: the reader's OWN finished extraction - the same fields it persists on the receipt / tax-change row,
 * after its zod strip and its clean step - never the model's raw text. So a field the reader drops (a volunteered name,
 * mobile or bank on a receipt) cannot sit in the cache, and an answer the reader could not use (truncated, no JSON,
 * nothing readable in it) is never stored: a broken read is retried, never replayed for a day. The image itself is never
 * stored, and neither is the prompt. The tax reader's own fields (the tax number, the legal name) ARE stored, because
 * they are what it returns and what the tax-change row keeps; the key is store-scoped, so one store can never read
 * another's.
 *
 * STALENESS CLASS: BOUNDED by the key - the store, the reader's extraction version, the model id, the prompt text and
 * the image - and by VISION_CACHE_TTL_SECONDS. What can change under an unchanged key is the provider's model behind the
 * same id, and the TTL bounds that window. A model or prompt change changes the key; so does a change to the reader's
 * own normalisation, which is what the version is for: bump it whenever the extraction shape or the code that fills it
 * changes, and yesterday's objects stop being served.
 *
 * A hit spends nothing, so the reader skips the quota charge and the usage row with the call. No KV binding (Node dev,
 * tests, a Worker without the namespace) = no cache: every read calls the model, exactly as before.
 */
import { createHash } from 'node:crypto';
import { cfBindings, type KVNamespaceLike } from '../../cf/bindings';
import logger from '../logger';

/** A re-upload of the same picture inside one review session is what this saves; a day is long enough and no longer. */
const VISION_CACHE_TTL_SECONDS = 24 * 60 * 60;

interface VisionRead {
  /** The store the read is for: one store never learns, from response timing, that another read the same image. */
  storeId: string;
  /** The reader's extraction version: bump it when the shape or the normalisation changes, so old objects stop being served. */
  version: string;
  /** The Workers AI model id the call would use. */
  model: string;
  /** The exact prompt the call would send. */
  prompt: string;
  /** The image, base64-encoded exactly as it is sent. */
  imageBase64: string;
}

// pq-allow(unused-export): asserted by apps/api/src/lib/ai/vision-read-cache.test.ts
export function visionCacheKey(read: VisionRead): string {
  const h = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
  return `ai:vision:${read.storeId}:${read.version}:${h(read.model)}:${h(read.prompt)}:${h(read.imageBase64)}`;
}

/** One model-id rule for both readers: the binding var, then the env var, then the default. */
export function resolveVisionModelId(
  fromBinding: unknown,
  fromEnv: unknown,
  fallback: string
): string {
  const pick = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  return pick(fromBinding) || pick(fromEnv) || fallback;
}

let testKv: KVNamespaceLike | null | undefined;

// pq-allow(unused-export): used by apps/api/src/lib/ai/vision-read-cache.test.ts
export function setVisionCacheKvForTests(kv: KVNamespaceLike | null | undefined): void {
  testKv = kv;
}

function visionKv(): KVNamespaceLike | undefined {
  return testKv !== undefined ? (testKv ?? undefined) : cfBindings()?.KV_CACHE;
}

/** The stored extraction for this image, or undefined when there is none (or it cannot be read). */
export async function readVisionAnswer<T>(read: VisionRead): Promise<T | undefined> {
  const kv = visionKv();
  if (!kv) return undefined;
  try {
    const raw = await kv.get(visionCacheKey(read));
    if (!raw) return undefined;
    return JSON.parse(raw) as T;
  } catch (err) {
    // A cache that cannot be read is a miss, never a failed read.
    logger.warn({ err }, '[vision-cache] read failed, calling the model');
    return undefined;
  }
}

/** Store a finished extraction. Callers pass only a value their own parse produced and accepted. */
export async function writeVisionAnswer(read: VisionRead, value: unknown): Promise<void> {
  const kv = visionKv();
  if (!kv) return;
  try {
    await kv.put(visionCacheKey(read), JSON.stringify(value), {
      expirationTtl: VISION_CACHE_TTL_SECONDS,
    });
  } catch (err) {
    // The caller already has its answer; a cache that cannot be written is not its problem.
    logger.warn({ err }, '[vision-cache] write failed');
  }
}
