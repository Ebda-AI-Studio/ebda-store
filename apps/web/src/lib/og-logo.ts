import { isAllowedAssetUrl } from './og-asset-url';

/**
 * The store logo for the /og card, read by us (never by the renderer): a slow, too big or unreadable file
 * must cost the card its logo and nothing else. Returns a data URI, or null with the reason logged.
 */

const TIMEOUT_MS = 3_000;
const MAX_LOGO_BYTES = 4 * 1024 * 1024;
/** Decoded size is width x height x 4 bytes and running out of memory cannot be caught. */
const MAX_LOGO_PIXELS = 9_000_000;

/** What the renderer can draw, told apart by the file's own bytes (not WebP or AVIF). */
function sniff(b: Uint8Array): { type: string; width: number; height: number } | null {
  if (b.length < 24) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    // A file cut short has no end chunk and would draw as an empty box.
    if (!Buffer.from(b.buffer, b.byteOffset, b.byteLength).includes('IEND')) return null;
    return { type: 'image/png', width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (view.getUint32(0) === 0x47494638) {
    return { type: 'image/gif', width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (view.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      // SOF0..SOF15, without the three markers in that range that are not frame headers.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { type: 'image/jpeg', width: view.getUint16(i + 7), height: view.getUint16(i + 5) };
      }
      i += 2 + view.getUint16(i + 2);
    }
  }
  return null;
}

async function readCapped(res: Response): Promise<Uint8Array | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_LOGO_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** `passing`: the next read may well work (slow, down, bad status). `lasting`: this file never will. */
type OgLogoProblem = 'passing' | 'lasting' | null;

/** The bytes of an allowed asset, or why not. */
async function readAsset(
  url: string
): Promise<Uint8Array | { reason: string; problem: 'passing' | 'lasting' }> {
  try {
    // A plain abort signal (not fetchWithDeadline): the address comes from the store's own settings.
    const res = await fetch(url, {
      next: { revalidate: 3600 },
      // Never follow one (a 3xx is not `ok`). Not 'error': workerd refuses that value and every read would throw.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return { reason: `status ${res.status}`, problem: 'passing' };
    return (await readCapped(res)) ?? { reason: 'empty or too big', problem: 'lasting' };
  } catch (error) {
    return { reason: error instanceof Error ? error.name : 'fetch failed', problem: 'passing' };
  }
}

/**
 * First of `candidates` that can be drawn. `problem` is what went wrong on the way, also when a later
 * candidate worked: a card drawn without the merchant's first choice must not be kept for long.
 */
export async function loadOgLogo(
  candidates: (string | null | undefined)[],
  rasterizeSvg: (svg: Uint8Array) => Promise<string | null>
): Promise<{ src: string | null; problem: OgLogoProblem }> {
  let problem: OgLogoProblem = null;
  const failed = (reason: string, kind: 'passing' | 'lasting') => {
    if (problem !== 'passing') problem = kind;
    // eslint-disable-next-line no-console -- the failure record (the card still answers 200)
    console.error(`[og] logo left out: ${reason}`);
  };
  for (const url of candidates) {
    if (!url) continue;
    // SEC-6: this is fetched server-side and the merchant chooses it: our media origin only.
    if (!isAllowedAssetUrl(url)) {
      failed('address not allowed', 'lasting');
      continue;
    }
    const bytes = await readAsset(url);
    if (!(bytes instanceof Uint8Array)) {
      failed(bytes.reason, bytes.problem);
    } else if (/\.svg(\?|#|$)/i.test(url)) {
      const png = await rasterizeSvg(bytes);
      if (png) return { src: png, problem };
      failed('SVG cannot be drawn here', 'lasting');
    } else {
      const info = sniff(bytes);
      if (
        info &&
        info.width > 0 &&
        info.height > 0 &&
        info.width * info.height <= MAX_LOGO_PIXELS
      ) {
        const data = Buffer.from(bytes).toString('base64');
        return { src: `data:${info.type};base64,${data}`, problem };
      }
      failed(info ? 'too many pixels' : 'not a PNG, JPEG or GIF', 'lasting');
    }
  }
  return { src: null, problem };
}
