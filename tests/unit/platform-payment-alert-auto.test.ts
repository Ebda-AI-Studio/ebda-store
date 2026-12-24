/**
 * With auto-confirm on, a payment can end up waiting for a person OUTSIDE the decision job. Each of those ways raises the operator alert too.
 * Real platform schema and decision code (tests/helpers/instapay-auto-world); only the queue is a mock.
 * Mutations: drop `alertOperator` from the enqueue catch / from resolveStuckDecisions, or the failed-read enqueue in the extract job.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  alert: vi.fn(async () => undefined),
  effects: vi.fn(async () => undefined),
  brain: vi.fn(async () => true),
  audit: vi.fn(async () => undefined),
  storeUpdate: vi.fn(async () => ({})),
  send: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({ sendAlert: h.alert }));
vi.mock('../../apps/api/src/services/billing/billing-notify', () => ({
  runBillingEffects: h.effects,
}));
vi.mock('../../apps/api/src/services/billing/instapay-notify-brain', () => ({
  notifyBrain: h.brain,
}));
vi.mock('../../apps/api/src/lib/inngest/client', () => ({
  inngest: {
    send: h.send,
    createFunction: (options: { id: string }, handler: unknown) => ({
      id: options.id,
      options,
      handler,
    }),
  },
}));
vi.mock('../../apps/api/src/middleware/security', async importOriginal => ({
  ...(await importOriginal<object>()),
  auditLog: h.audit,
}));
vi.mock('../../apps/api/src/services/billing/charge-amount', async importOriginal => ({
  ...(await importOriginal<object>()),
  resolvePlatformVat: async () => ({ enabled: false, rateBps: 0, mode: 'inclusive' }),
}));
vi.mock('../../apps/api/src/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeUpdate: h.storeUpdate,
}));
vi.mock(
  '../../apps/api/src/services/payment-providers/instapay-receipt.service',
  async importOriginal => {
    const real = await importOriginal<{ InstapayReceiptService: object }>();
    return {
      ...real,
      InstapayReceiptService: Object.assign(Object.create(real.InstapayReceiptService), {
        deleteImages: async () => undefined,
      }),
    };
  }
);
vi.mock('@ebda/database', async importOriginal => {
  const real = await importOriginal<typeof import('@ebda/database')>();
  const fake: Record<string, unknown> = {
    store: {
      findUnique: async () => ({ ownerId: null, billingSuspendedReason: null, name: 'Demo' }),
    },
  };
  const prisma = new Proxy(real.prisma, {
    get: (t, p) => (typeof p === 'string' && p in fake ? fake[p] : Reflect.get(t, p)),
  });
  return { ...real, prisma, withStore: (_id: string, fn: (tx: unknown) => unknown) => fn(prisma) };
});

import { registerPlatformRouter } from '../../apps/api/src/services/platform/router';
import {
  enqueueAutoConfirm,
  sweepStuckAutoConfirmations,
} from '../../apps/api/src/services/billing/instapay-auto-confirm.service';
import { instapayReceiptExtract } from '../../apps/api/src/lib/inngest/functions/instapay-receipt-extract';
import { InstapayReceiptService } from '../../apps/api/src/services/payment-providers/instapay-receipt.service';
import { setAutoMode } from '../../apps/api/src/services/billing/instapay-auto-settings';
import { A, HANDLE, buildWorld, seedClaim, type World } from '../helpers/instapay-auto-world';

let w: World;
beforeEach(async () => {
  process.env.EBDA_INSTAPAY_HANDLE = HANDLE;
  process.env.INSTAPAY_BRIDGE_SECRET = 'unit-bridge-secret-0123456789abcdef';
  process.env.BRAIN_BRIDGE_URL = 'https://brain.invalid/api/instapay/notify';
  Object.values(h).forEach(f => f.mockClear());
  registerPlatformRouter();
  w = buildWorld();
  await setAutoMode('shadow', 'ahmad', 'shadow for the test');
});
const waiting = (claimId: string) => ({
  name: 'billing/platform-payment.waiting',
  id: `platform-payment-alert-${claimId}`,
  data: { storeId: A, claimId },
});

describe('auto-confirm on: a payment left to a person outside the decision job alerts the operator', () => {
  it('the decision could not be queued', async () => {
    h.send.mockRejectedValueOnce(new Error('queue down'));
    const c = seedClaim(w);
    expect(await enqueueAutoConfirm(A, c.claimId)).toBe('failed');
    expect(h.send).toHaveBeenLastCalledWith(waiting(c.claimId));
  });

  it.each([
    ['pending', 1],
    ['rejected', 0],
  ])('a decision that died half way, claim %s: %i alert', async (status, alerts) => {
    const old = Date.now() - 20 * 60_000;
    const c = seedClaim(w, { claimedAt: old });
    w.db.prepare('UPDATE manual_payment_claims SET status = ? WHERE id = ?').run(status, c.claimId);
    w.db
      .prepare(
        `INSERT INTO instapay_auto_confirmations (id, store_id, claim_id, receipt_id, state, reasons, expected_amount_minor, is_first_payment, idempotency_key, created_at) VALUES ('died', ?, ?, ?, 'pending_decision', '[]', 5000, 1, 'k-died', ?)`
      )
      .run(A, c.claimId, c.receiptId, old);
    await sweepStuckAutoConfirmations();
    const sent = (h.send.mock.calls as unknown as Array<[{ name: string }]>).filter(
      ([e]) => e.name === 'billing/platform-payment.waiting'
    );
    expect(sent).toEqual(alerts ? [[waiting(c.claimId)]] : []);
  });

  it.each(['failed', 'skipped'] as const)('a picture read that ends %s', async outcome => {
    vi.spyOn(InstapayReceiptService, 'runExtraction').mockResolvedValueOnce(outcome);
    const ask = vi
      .spyOn(InstapayReceiptService, 'enqueueIfClaimed')
      .mockResolvedValueOnce('queued');
    await instapayReceiptExtract.handler({
      event: { name: 'instapay/receipt-extract', data: { storeId: A, receiptId: 'r1' } },
      step: { run: async (_: string, fn: () => unknown) => fn() },
      runId: 'test',
      attempt: 0,
    } as never);
    // an unreadable picture is decided now (a person, alerted); one already read is left alone
    expect(ask).toHaveBeenCalledTimes(outcome === 'failed' ? 1 : 0);
    ask.mockRestore();
  });
});
