import { newCspNonce } from '@ebda/shared';

/**
 * Per-response CSP nonce for HTML served from the worker's edge caches (Ruling CSP-WEB-1).
 *
 * A cached page was rendered with ONE nonce, written in its CSP header, in every `nonce="..."` attribute and in
 * the flight payload. Served as is, every visitor would get the same value, readable by anyone who fetched the
 * page, so it would no longer stop an injected script. `renewNonce` gives each response its own: it mints a fresh
 * nonce and replaces the old one, as a plain string, in the CSP header AND throughout the streamed body (attribute
 * values and the RSC payload alike), so the header and the page always agree and the stored copy is never touched.
 * The old nonce is 128 random bits, so it cannot occur in the page by accident. The length never changes, which
 * keeps the stream a pure substitution (a match split across two chunks is handled by holding back the tail).
 */
export function nonceOfCsp(csp: string | null): string | null {
  return csp ? (/'nonce-([^']+)'/.exec(csp)?.[1] ?? null) : null;
}

/** What a renewal touched, for the cost test (COST-LIMITS-1216): bytes searched and bytes copied. */
// pq-allow(unused-export): the test seam for the bytes-touched ceiling (tests/unit/store-edge-cpu-1216.test.ts)
export interface NonceRenewStats {
  scanned: number;
  copied: number;
}

/**
 * The same substitution on BYTES: no decode, no `split/join`, no re-encode (that was ~3 passes and 3 allocations of the whole
 * page on every cache hit). A nonce is ASCII and the fresh one has the same length, so the page is patched in a copy of each
 * chunk (the chunk itself may be shared with the stored copy through `tee`, so it is never written to), and a match cut by a
 * chunk edge is completed from a held-back tail of `from.length - 1` bytes. UTF-8 multi-byte sequences never contain ASCII
 * bytes, so a match can only be the nonce.
 */
function patchingStream(
  from: string,
  to: string,
  stats?: NonceRenewStats
): TransformStream<Uint8Array, Uint8Array> {
  const enc = new TextEncoder();
  const a = enc.encode(from);
  const b = enc.encode(to);
  const n = a.length;
  const first = a[0];
  let carry = new Uint8Array(0);
  const patch = (buf: Uint8Array) => {
    let i = buf.indexOf(first);
    while (i !== -1 && i <= buf.length - n) {
      let j = 1;
      while (j < n && buf[i + j] === a[j]) j++;
      if (j === n) {
        buf.set(b, i);
        i = buf.indexOf(first, i + n);
      } else i = buf.indexOf(first, i + 1);
    }
    if (stats) stats.scanned += buf.length;
  };
  return new TransformStream({
    transform(chunk, controller) {
      const buf = new Uint8Array(carry.length + chunk.length);
      buf.set(carry);
      buf.set(chunk, carry.length);
      if (stats) stats.copied += buf.length;
      patch(buf);
      const cut = Math.max(0, buf.length - (n - 1));
      carry = buf.slice(cut);
      if (cut > 0) controller.enqueue(buf.subarray(0, cut));
    },
    flush(controller) {
      if (carry.length > 0) controller.enqueue(carry);
    },
  });
}

function replacingStream(from: string, to: string): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let carry = '';
  const hold = from.length - 1;
  return new TransformStream({
    transform(chunk, controller) {
      // Replace first, then hold back the last `hold` characters: a match cut by the chunk edge is completed by
      // the next chunk, and nothing already replaced can match again (the fresh value differs from the old).
      const text = (carry + decoder.decode(chunk, { stream: true })).split(from).join(to);
      const cut = Math.max(0, text.length - hold);
      carry = text.slice(cut);
      if (cut > 0) controller.enqueue(encoder.encode(text.slice(0, cut)));
    },
    flush(controller) {
      const rest = carry + decoder.decode();
      if (rest) controller.enqueue(encoder.encode(rest.split(from).join(to)));
    },
  });
}

/** A copy of `res` carrying a fresh nonce; `res` itself is returned unchanged when it has no nonce policy. */
export function renewNonce(
  res: Response,
  fresh: string = newCspNonce(),
  stats?: NonceRenewStats
): Response {
  const csp = res.headers.get('content-security-policy');
  const old = nonceOfCsp(csp);
  if (!csp || !old || !res.body) return res;
  // A real nonce is ASCII and the fresh one has its length: the byte patch. Anything else keeps the text path.
  const bytewise = old.length === fresh.length && /^[\x21-\x7e]+$/.test(old + fresh);
  const out = new Response(
    res.body.pipeThrough(
      bytewise ? patchingStream(old, fresh, stats) : replacingStream(old, fresh)
    ),
    res
  );
  out.headers.set('content-security-policy', csp.split(old).join(fresh));
  // The preload `Link` header carries the nonce too (Next adds `nonce="..."` per font/style preload); left stale, a cached
  // page's preloads no longer match the CSP and are refused (Ruling STORE-EDGE-3).
  const link = res.headers.get('link');
  if (link) out.headers.set('link', link.split(old).join(fresh));
  out.headers.delete('content-length');
  return out;
}
