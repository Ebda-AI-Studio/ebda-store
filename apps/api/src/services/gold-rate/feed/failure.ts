/** Operator-safe diagnostics: never copy provider URLs, payloads, or thrown messages. */
export type FeedFailure =
  | { code: 'http'; status: number }
  | { code: 'timeout' | 'network' | 'schema' | 'quote-time' | 'quote-range' | 'spike' };

export type ReportFeedFailure = (reason: FeedFailure) => void;

export function rejectQuote(report: ReportFeedFailure, reason: FeedFailure): null {
  report(reason);
  return null;
}

export function fetchFailure(
  signal: AbortSignal,
  readingBody: boolean,
  error: unknown
): FeedFailure {
  if (signal.aborted || (error instanceof DOMException && error.name === 'TimeoutError'))
    return { code: 'timeout' };
  return { code: readingBody ? 'schema' : 'network' };
}
