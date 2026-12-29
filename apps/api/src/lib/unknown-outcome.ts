const UNKNOWN_OUTCOME_RE =
  /time(?:d)?[ -]?out|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|EPIPE|socket hang up|aborted|AbortError|UND_ERR_(?:HEADERS|BODY|SOCKET)/i;

/** True for a timeout / dropped-connection error: the send may or may not have gone out. */
export function isUnknownOutcomeError(err: unknown): boolean {
  const e = err as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown } | null;
  const parts = [e?.name, e?.code, e?.message, (e?.cause as { code?: unknown } | undefined)?.code]
    .filter(x => typeof x === 'string')
    .join(' ');
  return UNKNOWN_OUTCOME_RE.test(parts || String(err));
}
