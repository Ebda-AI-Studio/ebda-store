/**
 * PAY-CHECK-BROKEN-KEY-1222: only a missing key or a key the company itself refused is marked as a key problem. A 403
 * (it can be a firewall block), an outage or another refusal is not.
 */
import { describe, it, expect } from 'vitest';
import { gatewayRequest } from '@api/services/payment-providers/gateway-http';
import { createKashierProvider } from '@api/services/payment-providers/kashier.provider';
import { createPaymobProvider } from '@api/services/payment-providers/paymob.provider';
import { createFawryProvider } from '@api/services/payment-providers/fawry.provider';

const answering =
  (status: number, body: unknown = {}) =>
  async () =>
    new Response(JSON.stringify(body), { status });
const caught = (p: Promise<unknown>) => p.then(() => null).catch((e: unknown) => e);

describe('the gateway answer', () => {
  const call = (status: number) =>
    caught(gatewayRequest('op', answering(status), 'https://gw.test', { method: 'GET' }, 1000));

  it('401 is a key problem', async () => {
    expect(await call(401)).toMatchObject({ code: 'PROVIDER_MISCONFIGURED', keyProblem: true });
  });

  it.each([403, 400, 500, 429])('%i is not', async status => {
    expect(await call(status)).not.toMatchObject({ keyProblem: true });
  });
});

describe('a status question with a key missing', () => {
  const never = async (): Promise<Response> => {
    throw new Error('no call expected');
  };
  it.each([
    ['kashier', createKashierProvider({ fetchImpl: never })],
    ['paymob', createPaymobProvider({ fetchImpl: never })],
    ['fawry', createFawryProvider({ fetchImpl: never })],
  ])('%s', async (_n, provider) => {
    const err = await caught(provider.getStatus('ref', { mode: 'sandbox', settings: {} }));
    expect(err).toMatchObject({ code: 'PROVIDER_MISCONFIGURED', keyProblem: true });
  });
});

describe('Fawry refusing the merchant code or signature', () => {
  it.each([9901, 9946])('%i is a key problem', async statusCode => {
    const provider = createFawryProvider({
      fetchImpl: answering(200, { statusCode, statusDescription: 'no' }),
    });
    const err = await caught(
      provider.getStatus('ref', { merchantId: 'm', apiKey: 'k', mode: 'sandbox', settings: {} })
    );
    expect(err).toMatchObject({ code: 'PROVIDER_MISCONFIGURED', keyProblem: true });
  });
});
