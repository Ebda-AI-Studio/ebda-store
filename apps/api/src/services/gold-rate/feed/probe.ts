/**
 * Operator probe of the gold rate feed (PROD-READONLY-DRILL-1221, Ahmad): asks EVERY source exactly once and reports, per source, whether
 * it answered or the safe reason code it failed with (`failure.ts`: a code and an HTTP status, never a URL, body or thrown message).
 * Read-only by construction: no retry, no reused response, no stored rate, no alert, no page; the only thing it does is four GETs.
 */
import { FEED_TIMEOUT_MS } from './adapter';
import { fetchEgpPerXau } from './currency-api';
import { fetchUsdEgpMicro } from './er-api';
import { fetchXauUsdMicro, type FetchLike } from './gold-api';
import type { FeedFailure } from './failure';

type ProbeSource = 'spot' | 'fx' | 'currency-cdn' | 'currency-mirror';

interface SourceProbe {
  source: ProbeSource;
  ok: boolean;
  /** When the source's own data was current (ISO); present when it answered. */
  quotedAt?: string;
  /** The safe reason code; present when it did not answer. */
  reason?: FeedFailure;
}

interface FeedProbe {
  checkedAt: string;
  sources: SourceProbe[];
  /** A quote is possible right now: both legs of the primary answered, or at least one fallback mirror did. */
  canQuote: boolean;
}

export async function probeGoldFeed(
  deps: { fetchImpl?: FetchLike; now?: () => Date; timeoutMs?: number } = {}
): Promise<FeedProbe> {
  // Every call carries a deadline: the readers pass the probe's signal; a call without one gets the same timeout.
  const fetchImpl: FetchLike =
    deps.fetchImpl ??
    ((url, init) =>
      fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(FEED_TIMEOUT_MS) }));
  const now = (deps.now ?? (() => new Date()))();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), deps.timeoutMs ?? FEED_TIMEOUT_MS);
  try {
    const signal = ctl.signal;
    const nowMs = now.getTime();
    const one = async <T extends { atMs: number }>(
      source: ProbeSource,
      read: (report: (reason: FeedFailure) => void) => Promise<T | null>
    ): Promise<SourceProbe> => {
      let reason: FeedFailure | undefined;
      const got = await read(r => {
        reason = r;
      });
      return got
        ? { source, ok: true, quotedAt: new Date(got.atMs).toISOString() }
        : { source, ok: false, reason: reason ?? { code: 'network' } };
    };
    const sources = await Promise.all([
      one('spot', report => fetchXauUsdMicro(fetchImpl, signal, nowMs, report)),
      one('fx', report => fetchUsdEgpMicro(fetchImpl, signal, nowMs, report, true)),
      one('currency-cdn', report =>
        fetchEgpPerXau(fetchImpl, signal, nowMs, (_m, r) => report(r), 0)
      ),
      one('currency-mirror', report =>
        fetchEgpPerXau(fetchImpl, signal, nowMs, (_m, r) => report(r), 1)
      ),
    ]);
    const ok = (s: ProbeSource) => sources.find(x => x.source === s)?.ok === true;
    return {
      checkedAt: now.toISOString(),
      sources,
      canQuote: (ok('spot') && ok('fx')) || ok('currency-cdn') || ok('currency-mirror'),
    };
  } finally {
    clearTimeout(timer);
  }
}
