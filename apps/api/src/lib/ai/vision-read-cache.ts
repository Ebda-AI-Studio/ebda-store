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
 * WHAT IS STORED: the model's own JSON answer, i.e. the fields the readers already persist on the receipt / tax-change
 * row. The readers drop every personal field the model is not asked for; the image itself is never stored, and neither is
 * the prompt or the store id.
 *
 * STALENESS CLASS: BOUNDED by the key (the model id and the prompt text are in it) and by VISION_CACHE_TTL_SECONDS. What
 * can change under an unchanged key is the provider's model behind the same id, and the TTL bounds that window. A model
 * or prompt change changes the key.
 *
 * A hit spends nothing, so it skips the quota charge and the usage row with the call. A failed call caches nothing. No KV
 * binding (Node dev, tests, a Worker without the namespace) = no cache: every read calls the model, exactly as before.
 */
import { createHash } from 'node:crypto';
import { cfBindings, type KVNamespaceLike } from '../../cf/bindings';
import logger from '../logger';

/** A re-upload of the same picture inside one review session is what this saves; a day is long enough and no longer. */
const VISION_CACHE_TTL_SECONDS = 24 * 60 * 60;

interface VisionRead {
  /** The store the read is for: one store never learns, from response timing, that another read the same image. */
  storeId: string;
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
  return `ai:vision:${read.storeId}:${h(read.model)}:${h(read.prompt)}:${h(read.imageBase64)}`;
}

let testKv: KVNamespaceLike | null | undefined;

// pq-allow(unused-export): used by apps/api/src/lib/ai/vision-read-cache.test.ts
export function setVisionCacheKvForTests(kv: KVNamespaceLike | null | undefined): void {
  testKv = kv;
}

function visionKv(): KVNamespaceLike | undefined {
  return testKv !== undefined ? (testKv ?? undefined) : cfBindings()?.KV_CACHE;
}

async function readAnswer(key: string): Promise<unknown | undefined> {
  const kv = visionKv();
  if (!kv) return undefined;
  try {
    const raw = await kv.get(key);
    if (!raw) return undefined;
    return JSON.parse(raw) as unknown;
  } catch (err) {
    // A cache that cannot be read is a miss, never a failed read.
    logger.warn({ err }, '[vision-cache] read failed, calling the model');
    return undefined;
  }
}

async function writeAnswer(key: string, answer: unknown): Promise<void> {
  const kv = visionKv();
  if (!kv) return;
  try {
    await kv.put(key, JSON.stringify(answer), { expirationTtl: VISION_CACHE_TTL_SECONDS });
  } catch (err) {
    // The caller already has its answer; a cache that cannot be written is not its problem.
    logger.warn({ err }, '[vision-cache] write failed');
  }
}

/**
 * The cached answer when there is one, else `call()`, whose answer is cached. Only a well-formed (non-null, non-undefined)
 * answer is cached: a failure must be re-tried, never replayed.
 */
export async function cachedVisionAnswer(
  read: VisionRead,
  call: () => Promise<unknown>
): Promise<unknown> {
  const key = visionCacheKey(read);
  const hit = await readAnswer(key);
  if (hit !== undefined) {
    logger.info({ model: read.model }, '[vision-cache] hit');
    return hit;
  }
  const answer = await call();
  if (answer !== undefined && answer !== null) await writeAnswer(key, answer);
  return answer;
}
