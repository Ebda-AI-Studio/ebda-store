/**
 * TAP-PARTS-1: CI runs the guard in parallel parts (`TAP_PART=2/4`). Cases are dealt out one by one in the order the suite declares them, so
 * every case is in exactly one part, a new case gets a part by itself, and the long walks (qamar, dahab) spread evenly.
 * No TAP_PART: every case. A malformed value throws: it must never select nothing.
 */
export function partPicker(spec: string | undefined): () => boolean {
  if (!spec) return () => true;
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(spec);
  const part = Number(m?.[1]);
  const total = Number(m?.[2]);
  if (!m || part > total) throw new Error(`TAP_PART must be <part>/<total>, got "${spec}"`);
  let next = 0;
  return () => next++ % total === part - 1;
}
