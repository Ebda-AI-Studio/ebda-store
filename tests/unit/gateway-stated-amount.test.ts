/**
 * An order total is never a STATED paid amount. A gateway status answer reports `paidAmount` only when the captured or
 * paid field ITSELF is present; an answer that carries only the order's own amount reports it as unknown (undefined), so a
 * held payment cannot be released by the figure we asked for. A real 0 stays 0 (a stated amount of nothing), and a normal
 * full payment that states its paid field still settles.
 *
 * Through the real adapters and the real v2 bridge (the face the confirm service reads); only the HTTP is a double.
 * Fields used are the ones each gateway documents: Kashier `capturedAmount` (the order search projection documents no
 * amounts at all), Fawry status v2 `paymentAmount` (vs `orderAmount`), Paymob inquiry `amount_cents` of the TRANSACTION
 * (vs `order.amount_cents`). Whether live answers carry them is unconfirmed without a live call.
 */
import { describe, it, expect } from 'vitest';
import { V2ProviderBridge } from '@api/services/payment-providers/v2-bridge';
import { createKashierProvider } from '@api/services/payment-providers/kashier.provider';
import { createFawryProvider } from '@api/services/payment-providers/fawry.provider';
import { createPaymobProvider } from '@api/services/payment-providers/paymob.provider';
import type { ProviderCredentials } from '@api/services/payment-providers/types';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const kashierCreds: ProviderCredentials = {
  mode: 'sandbox',
  merchantId: 'MID-1',
  apiKey: 'k',
  secretKey: 's',
  settings: { methods: ['card'], display: 'en' },
};
const kashier = (entry: Record<string, unknown>) =>
  new V2ProviderBridge(
    createKashierProvider({
      fetchImpl: async () =>
        json({
          status: 'SUCCESS',
          data: [{ merchantOrderId: 'REF-1', orderId: 'u-1', ...entry }],
          pagination: { page: 1, pages: 1 },
        }),
    }),
    kashierCreds
  ).getPaymentStatus('REF-1');

const fawryCreds: ProviderCredentials = {
  mode: 'sandbox',
  merchantId: 'MC-1',
  apiKey: 'secure-key',
  settings: { methods: ['payatfawry'], expiryHours: 72 },
};
const fawry = (body: Record<string, unknown>) =>
  new V2ProviderBridge(
    createFawryProvider({
      fetchImpl: async () =>
        json({
          statusCode: 200,
          fawryRefNumber: '970177',
          merchantRefNumber: 'REF-1',
          orderStatus: 'PAID',
          ...body,
        }),
      timeoutMs: 100,
    }),
    fawryCreds
  ).getPaymentStatus('REF-1');

const paymobCreds: ProviderCredentials = {
  mode: 'sandbox',
  apiKey: 'secret',
  secretKey: 'api-key',
  webhookSecret: 'h',
  settings: { publicKey: 'pk', integrationIds: { card: 1 } },
};
const paymob = (tx: Record<string, unknown>) =>
  new V2ProviderBridge(
    createPaymobProvider({
      fetchImpl: async (url: string) =>
        new URL(url).pathname === '/api/auth/tokens'
          ? json({ token: 'tok' })
          : json({ id: 77, success: true, pending: false, ...tx }),
    }),
    paymobCreds
  ).getPaymentStatus('REF-1');

describe('Kashier: capturedAmount is the paid field; the order amount is not', () => {
  it('captured with only the ORDER amount: the paid amount is unknown, not the order total', async () => {
    const st = await kashier({ status: 'CAPTURED', amount: '100.00' });
    expect(st.status).toBe('completed');
    expect(st.paidAmount).toBeUndefined();
    expect(st.paidCurrency).toBeUndefined();
  });
  it('a captured amount of 0 (stated) stays 0', async () => {
    const st = await kashier({ status: 'CAPTURED', amount: '100.00', capturedAmount: 0 });
    expect(st.paidAmount).toBe(0);
  });
  it('the captured field present: that is the paid amount (a normal full payment settles)', async () => {
    const st = await kashier({ status: 'CAPTURED', amount: '100.00', capturedAmount: '100.00' });
    expect(st).toMatchObject({ paidAmount: 10_000, paidCurrency: 'EGP' });
  });
  it('a short captured amount is reported as short', async () => {
    const st = await kashier({ status: 'CAPTURED', amount: '100.00', capturedAmount: '90.00' });
    expect(st.paidAmount).toBe(9_000);
  });
});

describe('Fawry: paymentAmount is the paid field; orderAmount is not', () => {
  it('paid with only orderAmount: unknown', async () => {
    const st = await fawry({ orderAmount: 150.0 });
    expect(st.status).toBe('completed');
    expect(st.paidAmount).toBeUndefined();
  });
  it('paymentAmount 0 (stated) stays 0', async () => {
    const st = await fawry({ orderAmount: 150.0, paymentAmount: 0 });
    expect(st.paidAmount).toBe(0);
  });
  it('paymentAmount present: that is the paid amount', async () => {
    const st = await fawry({ orderAmount: 150.0, paymentAmount: 152.0 });
    expect(st).toMatchObject({ paidAmount: 15_200, paidCurrency: 'EGP' });
  });
  // a null field is a field the gateway did not state: read as unknown, never a malformed answer (a throw here made the
  // sweep skip the order every night for ever)
  it('paymentAmount null: unknown, not a malformed answer', async () => {
    const st = await fawry({ orderAmount: 150.0, paymentAmount: null });
    expect(st.status).toBe('completed');
    expect(st.paidAmount).toBeUndefined();
  });
  it('refundedAmount null on a refunded answer: the whole paid amount, not a malformed answer', async () => {
    const st = await fawry({
      orderStatus: 'REFUNDED',
      orderAmount: 150.0,
      paymentAmount: 150.0,
      refundedAmount: null,
    });
    expect(st.status).toBe('refunded');
    expect(st.refundedAmount).toBe(15_000);
  });
});

describe('Paymob: the transaction amount_cents is the paid field; order.amount_cents is not', () => {
  it('paid with only the order amount: unknown', async () => {
    const st = await paymob({ order: { id: 5, amount_cents: 10_000 } });
    expect(st.status).toBe('completed');
    expect(st.paidAmount).toBeUndefined();
  });
  it('amount_cents 0 (stated) stays 0', async () => {
    const st = await paymob({ amount_cents: 0, order: { id: 5, amount_cents: 10_000 } });
    expect(st.paidAmount).toBe(0);
  });
  it('amount_cents present: that is the paid amount', async () => {
    const st = await paymob({ amount_cents: 10_000, order: { id: 5, amount_cents: 10_000 } });
    expect(st).toMatchObject({ paidAmount: 10_000, paidCurrency: 'EGP' });
  });
});
