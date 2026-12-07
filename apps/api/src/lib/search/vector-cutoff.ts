/**
 * The relevance cut-off of the vector leg (Ruling SEARCH-CUTOFF-1): which of the nearest products a query keeps. Pure, so the live
 * leg (Vectorize on a store's Durable Object) and the offline replay of real bge-m3 scores
 * (tests/unit/search-vector-cutoff-eval.test.ts) run the SAME function.
 * Scores are cosine similarities in [-1, 1] (distance = 1 - score).
 */
// pq-allow(unused-export): wip branch, not wired in yet
export interface VectorScore {
  id: string;
  score: number;
}

// pq-allow(unused-export): wip branch, not wired in yet
export interface VectorCutoff {
  /** Keep a hit only within this cosine distance (1 - score). */
  maxDistance: number;
  /** Keep a hit only within this much score of the best hit. */
  band: number;
  /** The best hit must reach this score, else nothing is kept (a query whose nearest product is this far is about something else). */
  minTopScore: number;
}

// pq-allow(unused-export): wip branch, not wired in yet
export const DEFAULT_VECTOR_CUTOFF: VectorCutoff = {
  maxDistance: 0.55,
  band: 0.1,
  minTopScore: 0,
};

/** The hits the cut-off keeps, best first. */
// pq-allow(unused-export): wip branch, not wired in yet
export function cutVectorHits(hits: readonly VectorScore[], cut: VectorCutoff): VectorScore[] {
  if (hits.length === 0) return [];
  const top = Math.max(...hits.map(h => h.score));
  if (top < cut.minTopScore) return [];
  return hits
    .filter(h => 1 - h.score <= cut.maxDistance && h.score >= top - cut.band)
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
}
