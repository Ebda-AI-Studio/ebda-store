/**
 * PaymentService now always names the amount of a provider refund (refundOnDo). These tests pin
 * what each adapter puts on the wire for a named amount: the whole payment, a part, and a payment
 * that was already partly refunded at the provider. 180 EGP = 18000 piastres, 40 EGP = 4000.
 * No real call: every request goes to a fake fetch.
 */
import { describe, expect, it } from 'vitest';
import { createFawryProvider } from './fawry.provider';
import { createKashierProvider } from './kashier.provider';
import { createPaymobProvider } from './paymob.provider';
import type { PaymentProviderV2, ProviderCredentials } from './types';

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function fakeFetch(route: (call: Call) => unknown) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const raw = typeof init?.body === 'string' ? init.body : null;
    const call: Call = {
      url: String(url),
      method: init?.method ?? 'GET',
      body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null,
    };
    calls.push(call);
    return new Response(JSON.stringify(route(call)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, fetchImpl };
}

let seq = 0;
const ask = (p: PaymentProviderV2, creds: ProviderCredentials, ref: string, amountMinor: number) =>
  p.partialRefund(
    { providerRef: ref, idempotencyKey: `k-${++seq}`, reason: 'test', amountMinor },
    creds
  );

// ---------------------------------------------------------------- Paymob (piastres on the wire)
describe('Paymob refund with a named amount', () => {
  const creds: ProviderCredentials = { mode: 'sandbox', apiKey: 'sk_test_x', secretKey: 'api_x' };
  const OLD_DAY = '2020-01-01T10:00:00Z';

  function paymob(tx: Record<string, unknown>) {
    const f = fakeFetch(c => {
      if (c.url.endsWith('/api/auth/tokens')) return { token: 'tok' };
      if (c.url.endsWith('/transaction_inquiry')) return tx;
      return { success: true, pending: false, id: 777 };
    });
    const provider = createPaymobProvider({ fetchImpl: f.fetchImpl });
    const sent = () => f.calls.filter(c => /void_refund\/(refund|void)$/.test(c.url));
    return { provider, sent };
  }
  const paid = (extra: Record<string, unknown> = {}) => ({
    id: 55,
    success: true,
    pending: false,
    amount_cents: 18000,
    created_at: OLD_DAY,
    source_data: { type: 'card' },
    ...extra,
  });

  it('the whole payment named in piastres: one refund of 18000', async () => {
    const { provider, sent } = paymob(paid());
    const out = await ask(provider, creds, 'ord1', 18000);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].url).toMatch(/void_refund\/refund$/);
    expect(sent()[0].body).toEqual({ transaction_id: 55, amount_cents: 18000 });
    expect(out.amountMinor).toBe(18000);
    expect(out.refundedTotalMinor).toBe(18000);
  });

  it('a part (40 EGP): amount_cents 4000, never a void', async () => {
    const { provider, sent } = paymob(paid({ created_at: new Date().toISOString() }));
    const out = await ask(provider, creds, 'ord1', 4000);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].url).toMatch(/void_refund\/refund$/);
    expect(sent()[0].body).toEqual({ transaction_id: 55, amount_cents: 4000 });
    expect(out.amountMinor).toBe(4000);
  });

  it('the whole payment named on the day it was paid: the same-day void, which returns all of it', async () => {
    const { provider, sent } = paymob(paid({ created_at: new Date().toISOString() }));
    const out = await ask(provider, creds, 'ord1', 18000);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].url).toMatch(/void_refund\/void$/);
    expect(sent()[0].body).toEqual({ transaction_id: 55 });
    expect(out.amountMinor).toBe(18000);
  });

  it('already partly refunded at the provider (40 EGP): the rest, 14000, is refunded, never voided', async () => {
    const { provider, sent } = paymob(
      paid({ refunded_amount_cents: 4000, created_at: new Date().toISOString() })
    );
    const out = await ask(provider, creds, 'ord1', 14000);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].url).toMatch(/void_refund\/refund$/);
    expect(sent()[0].body).toEqual({ transaction_id: 55, amount_cents: 14000 });
    expect(out.refundedTotalMinor).toBe(18000);
  });

  it('already partly refunded: asking for the whole payment again sends nothing', async () => {
    const { provider, sent } = paymob(paid({ refunded_amount_cents: 4000 }));
    await expect(ask(provider, creds, 'ord1', 18000)).rejects.toMatchObject({
      code: 'REFUND_EXCEEDS_CAPTURED',
    });
    expect(sent()).toHaveLength(0);
  });
});

// -------------------------------------------------- Kashier (decimal JSON number on the wire)
describe('Kashier refund with a named amount', () => {
  const creds: ProviderCredentials = {
    mode: 'sandbox',
    merchantId: 'MID-1',
    secretKey: 'secret',
    apiKey: 'apikey',
  };

  const CAPTURED_180 = { status: 'CAPTURED', amount: '180.00', capturedAmount: '180.00' };

  function kashier(order: Record<string, unknown>) {
    const f = fakeFetch(c => {
      if (c.method === 'GET') {
        return {
          data: [{ merchantOrderId: 'ord1', orderId: 'KO-1', ...order }],
          pagination: { pages: 1 },
        };
      }
      return { status: 'SUCCESS', response: { transactionId: 'kt-1' } };
    });
    const provider = createKashierProvider({ fetchImpl: f.fetchImpl });
    const sent = () => f.calls.filter(c => c.method === 'PUT');
    return { provider, sent };
  }

  it('the whole payment: one REFUND of 180 (pounds, a JSON number)', async () => {
    const { provider, sent } = kashier(CAPTURED_180);
    const out = await ask(provider, creds, 'ord1', 18000);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].url).toMatch(/\/v3\/orders\/KO-1$/);
    expect(sent()[0].body).toMatchObject({ apiOperation: 'REFUND', transaction: { amount: 180 } });
    expect(out.amountMinor).toBe(18000);
  });

  it('a part (40 EGP): transaction.amount 40', async () => {
    const { provider, sent } = kashier(CAPTURED_180);
    const out = await ask(provider, creds, 'ord1', 4000);
    expect(sent()[0].body).toMatchObject({ transaction: { amount: 40 } });
    expect(out.amountMinor).toBe(4000);
  });

  it('a fractional part (12.50 EGP): transaction.amount 12.5, no float drift', async () => {
    const { provider, sent } = kashier(CAPTURED_180);
    await ask(provider, creds, 'ord1', 1250);
    expect(sent()[0].body).toMatchObject({ transaction: { amount: 12.5 } });
  });

  it('already partly refunded (40 EGP): the rest, 140, is asked for', async () => {
    const { provider, sent } = kashier({
      status: 'PARTIALLY_REFUNDED',
      amount: '180.00',
      capturedAmount: '180.00',
      refundedAmount: '40.00',
    });
    const out = await ask(provider, creds, 'ord1', 14000);
    expect(sent()[0].body).toMatchObject({ transaction: { amount: 140 } });
    expect(out.amountMinor).toBe(14000);
  });

  it('already partly refunded: asking for the whole payment again sends nothing', async () => {
    const { provider, sent } = kashier({
      status: 'PARTIALLY_REFUNDED',
      amount: '180.00',
      capturedAmount: '180.00',
      refundedAmount: '40.00',
    });
    await expect(ask(provider, creds, 'ord1', 18000)).rejects.toMatchObject({
      code: 'REFUND_EXCEEDS_CAPTURED',
    });
    expect(sent()).toHaveLength(0);
  });

  it('the order lists no amounts: the named amount is still sent as it is (Kashier enforces the cap)', async () => {
    const { provider, sent } = kashier({ status: 'CAPTURED' });
    const out = await ask(provider, creds, 'ord1', 18000);
    expect(sent()[0].body).toMatchObject({ transaction: { amount: 180 } });
    expect(out.amountMinor).toBe(18000);
  });
});

// ------------------------------------------------------ Fawry (decimal JSON number on the wire)
describe('Fawry refund with a named amount', () => {
  const creds: ProviderCredentials = { mode: 'sandbox', merchantId: 'MC-1', apiKey: 'secure-key' };

  function fawry(status: Record<string, unknown>) {
    const f = fakeFetch(c =>
      c.method === 'GET'
        ? {
            statusCode: 200,
            fawryRefNumber: 998877,
            orderAmount: 180,
            paymentAmount: 180,
            ...status,
          }
        : { statusCode: 200, statusDescription: 'Operation done successfully' }
    );
    const provider = createFawryProvider({ fetchImpl: f.fetchImpl });
    const sent = () => f.calls.filter(c => c.method === 'POST');
    return { provider, sent };
  }

  it('the whole payment: refundAmount 180', async () => {
    const { provider, sent } = fawry({ orderStatus: 'PAID' });
    const out = await ask(provider, creds, 'ord1', 18000);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].url).toMatch(/payments\/refund$/);
    expect(sent()[0].body).toMatchObject({ referenceNumber: '998877', refundAmount: 180 });
    expect(out.amountMinor).toBe(18000);
  });

  it('a part (40 EGP): refundAmount 40', async () => {
    const { provider, sent } = fawry({ orderStatus: 'PAID' });
    const out = await ask(provider, creds, 'ord1', 4000);
    expect(sent()[0].body).toMatchObject({ refundAmount: 40 });
    expect(out.amountMinor).toBe(4000);
  });

  it('already partly refunded and the amount reported (40 EGP): the rest, 140', async () => {
    const { provider, sent } = fawry({ orderStatus: 'PARTIAL_REFUNDED', refundedAmount: 40 });
    const out = await ask(provider, creds, 'ord1', 14000);
    expect(sent()[0].body).toMatchObject({ refundAmount: 140 });
    expect(out.refundedTotalMinor).toBe(18000);
  });

  it('already partly refunded and the amount reported: the whole payment again sends nothing', async () => {
    const { provider, sent } = fawry({ orderStatus: 'PARTIAL_REFUNDED', refundedAmount: 40 });
    await expect(ask(provider, creds, 'ord1', 18000)).rejects.toMatchObject({
      code: 'REFUND_EXCEEDS_CAPTURED',
    });
    expect(sent()).toHaveLength(0);
  });

  it('already partly refunded, amount NOT reported: the named 140 is sent and Fawry enforces the cap', async () => {
    const { provider, sent } = fawry({ orderStatus: 'PARTIAL_REFUNDED' });
    await ask(provider, creds, 'ord1', 14000);
    expect(sent()[0].body).toMatchObject({ refundAmount: 140 });
  });
});
