/**
 * COST-LIMITS-1216: a batch RPC (`stockOps` / `mutateMany`) answers each item on its own. An item that THREW (an unexpected
 * failure, not a refusal: refusals are answers) is reported as `{ threw }`; its string `code` and numeric `status` are kept so the
 * caller can reject with the same code a single call would have carried, instead of a bare message.
 */
export type Threw = { threw: string; code?: string; status?: number };

export function threwOf(e: unknown): Threw {
  const o = e as { code?: unknown; status?: unknown } | null | undefined;
  return {
    threw: e instanceof Error ? e.message : String(e),
    ...(typeof o?.code === 'string' ? { code: o.code } : {}),
    ...(typeof o?.status === 'number' ? { status: o.status } : {}),
  };
}
