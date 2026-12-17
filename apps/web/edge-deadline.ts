/**
 * The Worker's own store lookups (`storeVerdict`, `isDemoStoreHost`) answer three waiting parties: the finished page, the `/`
 * language redirect and the retry screen all hold until the verdict returns. A lookup that never answers would hold them with
 * it, so it is raced against a fixed time here and the existing catch decides (fail closed, or keep the last verdict).
 * A timer race, not an AbortSignal, like `fetchWithDeadline`; the late answer is dropped.
 */
export const EDGE_LOOKUP_DEADLINE_MS = 3_000;

export function withEdgeDeadline<T>(work: Promise<T>, ms = EDGE_LOOKUP_DEADLINE_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('edge store lookup exceeded its deadline')),
      ms
    );
    work.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
