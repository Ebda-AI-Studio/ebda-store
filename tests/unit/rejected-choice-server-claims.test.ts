/**
 * Row 364: the "payment rejected" label on the chosen plan is read from the claims the billing page loads. Those claims are built here by
 * the REAL listStoreClaims (newest first, as the server returns them; JSON round trip like the wire), not hand-written, so the rule is
 * proven on a payload the API actually produces.
 * Mutation: drop the planCode/interval match -> a rejected Growth receipt shows on a Basic choice.
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ claims: [] as Array<Record<string, unknown>> }));
vi.mock('@ebda/database', async importOriginal => {
  const real = await importOriginal<typeof import('@ebda/database')>();
  const tx = {
    // the service asks for createdAt desc: the fake honours it the way the database does
    manualPaymentClaim: {
      findMany: async () =>
        [...h.claims].sort(
          (a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime()
        ),
    },
    instapayReceipt: { findMany: async () => [] },
    instapayAutoConfirmation: { findMany: async () => [] },
  };
  return { ...real, withStore: (_id: string, fn: (t: unknown) => unknown) => fn(tx) };
});

import { listStoreClaims } from '@api/services/billing/account.service';
import { rejectedChoice } from '../../apps/admin/src/components/billing/rejected-choice';

const row = (
  id: string,
  planCode: string,
  billingInterval: 'monthly' | 'yearly',
  status: 'pending' | 'confirmed' | 'rejected',
  day: number
) => ({
  id,
  planCode,
  billingInterval,
  amountMinor: 49_900,
  method: 'instapay',
  paymentReference: 'EBD-1',
  payerReference: null,
  status,
  reviewNote: null,
  createdAt: new Date(Date.UTC(2026, 11, day)),
  reviewedAt: null,
});
const wire = async () =>
  JSON.parse(JSON.stringify(await listStoreClaims('s1'))) as Parameters<typeof rejectedChoice>[0];

describe('rejectedChoice on the server claims payload', () => {
  it('is true only for a rejected newest plan claim of exactly the pending plan and interval', async () => {
    h.claims = [
      row('old', 'growth', 'yearly', 'confirmed', 1),
      row('new', 'growth', 'yearly', 'rejected', 5),
    ];
    const claims = await wire();
    expect(rejectedChoice(claims, { pendingPlanCode: 'growth', billingInterval: 'yearly' })).toBe(
      true
    );
    // the merchant then picked Basic (canceled plan): the Growth rejection must not follow them
    expect(rejectedChoice(claims, { pendingPlanCode: 'basic', billingInterval: 'yearly' })).toBe(
      false
    );
    expect(rejectedChoice(claims, { pendingPlanCode: 'growth', billingInterval: 'monthly' })).toBe(
      false
    );
    expect(rejectedChoice(claims, { pendingPlanCode: null, billingInterval: 'yearly' })).toBe(
      false
    );
  });
  it('an active store compares with the interval it CHOSE (pendingBillingInterval), not the one it runs', async () => {
    h.claims = [row('r', 'growth', 'yearly', 'rejected', 5)];
    const claims = await wire();
    const active = { pendingPlanCode: 'growth', billingInterval: 'monthly' as const };
    expect(rejectedChoice(claims, { ...active, pendingBillingInterval: 'yearly' })).toBe(true);
    expect(rejectedChoice(claims, { ...active, pendingBillingInterval: 'monthly' })).toBe(false);
    // no pending interval (a trialing store): the plain interval decides
    expect(rejectedChoice(claims, { ...active, pendingBillingInterval: null })).toBe(false);
    expect(rejectedChoice(claims, { pendingPlanCode: 'growth', billingInterval: 'yearly' })).toBe(
      true
    );
  });
  it('a newer pending claim, or a newer add-on claim, decides: only the newest PLAN claim counts', async () => {
    h.claims = [
      row('r', 'growth', 'yearly', 'rejected', 1),
      row('p', 'growth', 'yearly', 'pending', 5),
    ];
    expect(
      rejectedChoice(await wire(), { pendingPlanCode: 'growth', billingInterval: 'yearly' })
    ).toBe(false);
    h.claims = [
      row('r', 'growth', 'yearly', 'rejected', 1),
      row('a', 'addon:ai-pack', 'monthly', 'pending', 5),
    ];
    expect(
      rejectedChoice(await wire(), { pendingPlanCode: 'growth', billingInterval: 'yearly' })
    ).toBe(true);
  });
});
