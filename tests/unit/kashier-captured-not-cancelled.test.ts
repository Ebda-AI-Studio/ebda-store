/**
 * An order answer that says money was captured, on an order it does not call paid, must never let the nightly sweep cancel
 * the order. In-process fetch only.
 */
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

const status = (entry: Record<string, unknown>) =>
  new V2ProviderBridge(
    createKashierProvider({
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            data: [{ merchantOrderId: 'REF-1', orderId: 'u-1', ...entry }],
            pagination: { page: 1, pages: 1 },
          })
        )) as typeof fetch,
    }),
    creds
  ).getPaymentStatus('REF-1');

const sweep = async (entry: Record<string, unknown>) => {
  try {
    const st = await status(entry);
    return decideAutoCancelAction({
      hasGatewayPayment: true,
      providerReachable: true,
      providerStatus: st.status,
      provider: 'kashier',
    });
  } catch {
    return decideAutoCancelAction({ hasGatewayPayment: true, providerReachable: false });
  }
};

const WORDS = [
  'AUTHORIZED',
  'CANCELLED',
  'REVERSED',
  'FAILED',
  'REJECTED',
  'EXPIRED',
  'INITIATED',
  'SETTLING',
];

describe('money captured on an order that is not called paid', () => {
  it.each(WORDS)('%s: the sweep skips, under the documented name and the old one', async word => {
    expect(await sweep({ status: word, totalCapturedAmount: 1000 })).toBe('skip');
    expect(await sweep({ status: word, capturedAmount: '1000.00' })).toBe('skip');
  });

  it.each(WORDS.filter(w => w !== 'AUTHORIZED' && w !== 'INITIATED' && w !== 'SETTLING'))(
    '%s with nothing captured is still cancelled',
    async word => {
      expect(await sweep({ status: word })).toBe('cancel');
      expect(await sweep({ status: word, totalCapturedAmount: 0 })).toBe('cancel');
    }
  );

  // a finished refund cannot be told from a pending one, so money that shows as refunded is a person's call
  it.each(['CAPTURED', 'CANCELLED', 'REVERSED'])(
    '%s with all of it shown as refunded: held, never cancelled',
    async word => {
      expect(
        await sweep({ status: word, totalCapturedAmount: 1000, totalRefundedAmount: 1000 })
      ).toBe('held');
    }
  );

  // the shape of a TEST-mode answer after a void (2026-12-23); ids are made up
  it('a voided payment reads cancelled with nothing captured, and the order is cancelled', async () => {
    const voided = {
      status: 'CANCELLED',
      order: { amount: 10 },
      totalCapturedAmount: 0,
      totalRefundedAmount: 0,
      totalAuthorizedAmount: 0,
    };
    expect((await status(voided)).status).toBe('cancelled');
    expect(await sweep(voided)).toBe('cancel');
  });

  it('cancelled with more captured than came back is held', async () => {
    const entry = { order: { amount: 10 }, totalCapturedAmount: 10, totalRefundedAmount: 3 };
    expect(await sweep({ status: 'CANCELLED', ...entry })).toBe('held');
  });

  it('a paid order is answered as before', async () => {
    expect((await status({ status: 'CAPTURED', totalCapturedAmount: 1000 })).status).toBe(
      'completed'
    );
  });
});
