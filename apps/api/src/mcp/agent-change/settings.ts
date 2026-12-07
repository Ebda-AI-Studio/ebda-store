import { withStore } from '@ebda/database';

/**
 * The merchant's limits for what an assistant (MCP key) may change WITHOUT asking (`store.settings.agentApproval`).
 * Safe defaults; a merchant may tighten them or loosen them only inside fixed bounds, so no stored value can switch the approval step off.
 * Enforced on the server (engine.ts), never by a skill or a prompt.
 */
export interface AgentApprovalSettings {
  /** A price (or compare-at price) falling by more than this share of its value at the START of the window needs approval. */
  priceDropPercent: number;
  /** A percentage coupon above this value needs approval. */
  couponPercent: number;
  /** A fixed coupon above this many piastres needs approval. */
  couponFixedMinor: number;
  /** The rolling window the price drop is measured over. */
  windowHours: number;
  /** More than this many product changes within an hour need approval. */
  productsPerHour: number;
}

export const AGENT_APPROVAL_DEFAULTS: AgentApprovalSettings = {
  priceDropPercent: 20,
  couponPercent: 30,
  couponFixedMinor: 50_000,
  windowHours: 24,
  productsPerHour: 20,
};

/** Inclusive bounds a stored value is clamped into. */
// pq-allow(unused-export): a test seam, tests/unit/agent-change-settings.test.ts pins the bounds
export const AGENT_APPROVAL_BOUNDS: Record<keyof AgentApprovalSettings, [number, number]> = {
  priceDropPercent: [1, 50],
  couponPercent: [1, 50],
  couponFixedMinor: [1_000, 200_000],
  windowHours: [1, 72],
  productsPerHour: [1, 50],
};

/** Always returns a complete, in-bounds object: an absent, malformed or out-of-range value falls back to the default or the nearest bound. */
export function resolveAgentApprovalSettings(raw: unknown): AgentApprovalSettings {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = { ...AGENT_APPROVAL_DEFAULTS };
  for (const k of Object.keys(AGENT_APPROVAL_BOUNDS) as Array<keyof AgentApprovalSettings>) {
    const v = src[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const [lo, hi] = AGENT_APPROVAL_BOUNDS[k];
    out[k] = Math.min(hi, Math.max(lo, Math.round(v)));
  }
  return out;
}

export async function loadAgentApprovalSettings(storeId: string): Promise<AgentApprovalSettings> {
  const row = await withStore(storeId, tx =>
    tx.store.findUnique({ where: { id: storeId }, select: { settings: true } })
  );
  const settings = (row?.settings ?? {}) as Record<string, unknown>;
  return resolveAgentApprovalSettings(settings.agentApproval);
}
