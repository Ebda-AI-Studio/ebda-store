/**
 * The two compare-and-set statements of the provider flows, each ONE conditional `updateMany` whose count is the answer (on the
 * platform D1 the prisma-lite `updateMany` is a single conditional statement since #1298, so `count` is `changes()`; a loser of a
 * race matches nothing). They live here, taking the client as an argument, so the SAME functions run in production (with `prisma`)
 * and in the workerd + D1 tests (with a client over the real D1 binding, `workers-do/provider-claims-d1.test.ts`, where the
 * interleave is forced exactly). Ruling PROVIDERS-ACTIVATION-3.
 */

interface ManyWriter {
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
}
interface ClaimDb {
  providerActivationRequest: ManyWriter;
  providerVerification: ManyWriter;
}

/**
 * THE CLAIM of a merchant-requested activation: only a row that is STILL `requested` can become `activated`. `true` = this caller
 * won the claim, `false` = another confirm already took it (the caller answers 409 ALREADY_ACTIVE and changes nothing).
 */
export async function claimRequestedActivation(
  db: ClaimDb,
  id: string,
  storeId: string,
  data: Record<string, unknown>
): Promise<boolean> {
  const res = await db.providerActivationRequest.updateMany({
    where: { id, storeId, status: 'requested' },
    data,
  });
  // Exactness is required: count 1 = this caller won the claim, 0 = another confirm took it first. The conditional UPDATE is keyed by id
  // and status and no trigger writes rows on provider_activation_requests, so `changes()` cannot exceed 1.
  // d1-exact-ok: ONE conditional UPDATE (id + status 'requested'); count 1 is the claim winner, no trigger rows on this table
  return res.count === 1;
}

/**
 * The auto "ready to verify" flip: only a provider that is not ready yet can be flipped. `true` = this caller flipped it and alone
 * raises the alert, `false` = another operation flipped it first.
 */
export async function flipProviderReady(
  db: ClaimDb,
  provider: string,
  now: Date
): Promise<boolean> {
  const res = await db.providerVerification.updateMany({
    where: { provider, readyAt: null },
    data: { readyAt: now },
  });
  // Exactness is required: count 1 = this caller flipped it and alone sends the alert, 0 = another operation flipped it first.
  // d1-exact-ok: ONE conditional UPDATE (provider + readyAt null); count 1 is the flipper, no trigger rows on provider_verifications
  return res.count === 1;
}
