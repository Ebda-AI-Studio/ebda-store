/**
 * An order answer that is missing a figure, or whose state cannot be read, stays UNKNOWN: never a real 0, and never a word
 * that lets the nightly sweep cancel the order. In-process fetch only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideAutoCancelAction } from '../../apps/api/src/lib/inngest/functions/order-auto-cancel-unpaid';
import { createKashierProvider } from '@api/services/payment-providers/kashier.provider';
import type { ProviderCredentials } from '@api/services/payment-providers/types';
import { V2ProviderBridge } from '@api/services/payment-providers/v2-bridge';
import { KASHIER_STUB } from '../stubs/kashier-stub';

const creds = {
  merchantId: KASHIER_STUB.merchantId,
  secretKey: KASHIER_STUB.secretKey,
  apiKey: KASHIER_STUB.apiKey,
  mode: 'test',
} as ProviderCredentials;

const documented = fs.readFileSync(
  path.join(__dirname, '../contracts/kashier/order-reconciliation.official.response.json'),
  'utf8'
);

/** The documented order entry with `patch` applied; a key patched to `undefined` is left out of the JSON. */
function provider(patch: Record<string, unknown>, sent: string[] = []) {
  const body = JSON.parse(documented) as { data: Array<Record<string, unknown>> };
  Object.assign(body.data[0]!, patch);
  const fetchImpl = (async (_url: unknown, init?: { method?: string }) => {
    sent.push(init?.method ?? 'GET');
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return createKashierProvider({ fetchImpl });
}

const status = (patch: Record<string, unknown>) =>
  new V2ProviderBridge(provider(patch), creds).getPaymentStatus('your-order-reference');

const sweep = async (patch: Record<string, unknown>) => {
  try {
    const st = await status(patch);
    return decideAutoCancelAction({
      hasGatewayPayment: true,
      providerReachable: true,
      providerStatus: st.status,
      refundedAmount: st.refundedAmount,
      provider: 'kashier',
    });
  } catch {
    return decideAutoCancelAction({ hasGatewayPayment: true, providerReachable: false });
  }
};

describe('a missing money figure is unknown, never 0', () => {
  it.each([undefined, null])(
    'totalRefundedAmount %s: the refunded total is not reported',
    async v => {
      const st = await status({ totalRefundedAmount: v });
      expect(st.refundedAmount).toBeUndefined();
      expect(st.paidAmount).toBe(1_117_951);
    }
  );

  it.each([0, '0', '0.00'])('totalRefundedAmount %j is a stated 0', async v => {
    expect((await status({ totalRefundedAmount: v })).refundedAmount).toBe(0);
  });

  it.each([undefined, null])('totalCapturedAmount %s: the paid amount is not reported', async v => {
    const st = await status({ totalCapturedAmount: v });
    expect(st.paidAmount).toBeUndefined();
    expect(st.status).toBe('completed');
    expect(await sweep({ totalCapturedAmount: v })).toBe('reconcile_paid');
  });

  it('a captured total of 0 is stated, so the confirm path holds the order as short', async () => {
    expect((await status({ totalCapturedAmount: 0 })).paidAmount).toBe(0);
  });

  it('with no order amount the stated totals are still read, and a refunded order is not completed', async () => {
    const patch = { order: undefined, totalRefundedAmount: '100.00' };
    expect(await status(patch)).toMatchObject({
      status: 'partially_refunded',
      paidAmount: 1_117_951,
      refundedAmount: 10_000,
    });
    expect(await sweep(patch)).toBe('held');
  });

  it('amounts sent as text are read', async () => {
    expect(
      await status({ order: { amount: '11179.51' }, totalCapturedAmount: '11179.51' })
    ).toMatchObject({ amount: 1_117_951, paidAmount: 1_117_951 });
  });
});

describe('a state that cannot be read never cancels', () => {
  it.each([
    ['no status', { status: undefined }],
    ['a null status', { status: null }],
    ['a word outside the list', { status: 'SETTLING' }],
    ['pending with money captured', { status: 'INITIATED' }],
    ['failed with money captured', { status: 'FAILED' }],
    ['expired with money captured', { status: 'EXPIRED' }],
    ['authorized with money captured', { status: 'AUTHORIZED' }],
    ['cancelled with money captured', { status: 'CANCELLED' }],
  ])('%s: the sweep skips', async (_name, patch) => {
    await expect(status(patch)).rejects.toMatchObject({ code: 'PROVIDER_REJECTED' });
    expect(await sweep(patch)).toBe('skip');
  });

  it('a pending order with nothing captured is still cancelled', async () => {
    expect(await sweep({ status: 'INITIATED', totalCapturedAmount: 0 })).toBe('cancel');
  });
});

describe('a refund with no stated refunded total', () => {
  it('still refuses more than was captured, before anything is sent', async () => {
    const sent: string[] = [];
    const p = provider({ orderId: 'kashier-order-1', totalRefundedAmount: undefined }, sent);
    await expect(
      p.partialRefund(
        { providerRef: 'your-order-reference', idempotencyKey: 'r1', amountMinor: 1_117_952 },
        creds
      )
    ).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_CAPTURED' });
    expect(sent).toEqual(['GET']);
  });
});

// The shapes a TEST-mode run of 2026-12-23 answered with.
describe('as Kashier answered in test mode', () => {
  it('a refund answer keeps its running total beside the amount, not under payload', async () => {
    const order = JSON.parse(documented) as { data: Array<Record<string, unknown>> };
    Object.assign(order.data[0]!, { orderId: 'kashier-order-1', totalRefundedAmount: 3 });
    const fetchImpl = (async (_url: unknown, init?: { method?: string }) =>
      new Response(
        JSON.stringify(
          init?.method === 'PUT'
            ? {
                status: 'SUCCESS',
                response: {
                  status: 'PARTIALLY_REFUNDED',
                  transactionId: 'TX-2',
                  amount: 3,
                  totalRefundedAmount: 6,
                },
              }
            : order
        )
      )) as typeof fetch;
    const out = await createKashierProvider({ fetchImpl }).partialRefund(
      { providerRef: 'your-order-reference', idempotencyKey: 'r2', amountMinor: 300 },
      creds
    );
    expect(out).toMatchObject({ refundRef: 'TX-2', amountMinor: 300, refundedTotalMinor: 600 });
  });

  it('everything captured came back and no order amount: refunded, not partly', async () => {
    const patch = { order: undefined, totalRefundedAmount: 11_179.51 };
    expect((await status(patch)).status).toBe('refunded');
  });
});
