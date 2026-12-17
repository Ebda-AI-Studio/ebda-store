/**
 * The Worker's own store lookups (`storeVerdict`, `isDemoStoreHost`) answer three waiting parties: the finished page, the `/`
 * language redirect and the retry screen all hold until the verdict returns. A lookup that never answers would hold them with
 * it, so it is raced against a fixed time here and the existing catch decides (fail closed, or keep the last verdict).
 * A timer race, not an AbortSignal, like `fetchWithDeadline`; the late answer is dropped.
 */
const EDGE_LOOKUP_DEADLINE_MS = 3_000;

/** The lookup missed its time: told apart from a real answer, because a slow answer is not a "no" worth remembering for long. */
export class EdgeDeadlineError extends Error {
  constructor() {
    super('edge store lookup exceeded its deadline');
  }
}

export function withEdgeDeadline<T>(work: Promise<T>, ms = EDGE_LOOKUP_DEADLINE_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new EdgeDeadlineError());
    }, ms);
    work.then(
      value => {
        clearTimeout(timer);
        // An answer that comes after the deadline is nobody's: cancel its body so it does not hold the connection.
        if (late && value instanceof Response) void value.body?.cancel().catch(() => {});
        else resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
