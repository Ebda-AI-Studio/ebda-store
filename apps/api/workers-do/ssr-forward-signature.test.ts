import { describe, expect, it } from 'vitest';
import { CLIENT_IP_HEADER, SSR_AUTH_HEADER, resolveClientAddress } from '../src/cf/ssr-client-ip';
import { signLegacyV1ClientIp } from '../../../tests/helpers/legacy-v1-signature';

// Register row 766 on workerd (real WebCrypto): the storefront's address signature must be bound to the request. The old v1
// signature covered the address only, so with the proxy-hop flag (which widens WHERE a forwarded address is believed to any route)
// one captured v1 header could be replayed on sign-in, forgot-password, anything. v1 is retired; v2 binds method + path + host + time.
const SECRET = 'workers-do-revalidate-secret';
const EGRESS = '2a06:98c0:3600::103';
const SHOPPER = '203.0.113.7';
const HOST = 'ameliaaurum.com';
const hex = (b: ArrayBuffer) =>
  Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');

async function v2(method: string, pathAndQuery: string, ip = SHOPPER, ts = Date.now()) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(SECRET), 'HKDF', false, [
    'deriveKey',
  ]);
  const key = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: enc.encode('ebda-ssr-forward.v2'),
    },
    base,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign']
  );
  const msg = `ebda-ssr-forward.v2\n${method}\n${pathAndQuery}\n${HOST}\n${ip}\n${ts}`;
  return `${ts}.${hex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)))}`;
}

const req = (method: string, path: string, h: Record<string, string>) =>
  new Request(`https://api.ebda.app${path}`, {
    method,
    headers: { 'cf-connecting-ip': EGRESS, 'x-store-domain': HOST, ...h },
  });

describe('the storefront address signature is bound to the request', () => {
  it('control: a v2 signature on its own method + path is honoured (on a proxied route too)', async () => {
    const sig = await v2('POST', '/api/v1/auth/forgot-password');
    const r = await resolveClientAddress(
      req('POST', '/api/v1/auth/forgot-password', {
        [CLIENT_IP_HEADER]: SHOPPER,
        'x-ebda-ssr-v2': sig,
        'x-ebda-proxy-hop': '1',
      }),
      SECRET
    );
    expect(r).toMatchObject({ ip: SHOPPER, forwarded: true });
  });

  it('a v1 signature replayed with the proxy-hop flag on another route is refused', async () => {
    const v1 = await signLegacyV1ClientIp(SECRET, SHOPPER); // what a captured render request carries
    for (const [method, path] of [
      ['GET', '/api/v1/public/products'],
      ['POST', '/api/v1/auth/login'],
      ['POST', '/api/v1/auth/forgot-password'],
    ] as const) {
      const r = await resolveClientAddress(
        req(method, path, {
          [CLIENT_IP_HEADER]: SHOPPER,
          [SSR_AUTH_HEADER]: v1,
          'x-ebda-proxy-hop': '1',
        }),
        SECRET
      );
      expect(r, `${method} ${path}`).toMatchObject({ ip: EGRESS, forwarded: false });
    }
  });

  it('a v2 signature made for one route is refused on another (method and path are signed)', async () => {
    const sig = await v2('GET', '/api/v1/public/products');
    for (const [method, path] of [
      ['POST', '/api/v1/auth/login'],
      ['GET', '/api/v1/public/categories'],
      ['POST', '/api/v1/public/products'],
    ] as const) {
      const r = await resolveClientAddress(
        req(method, path, {
          [CLIENT_IP_HEADER]: SHOPPER,
          'x-ebda-ssr-v2': sig,
          'x-ebda-proxy-hop': '1',
        }),
        SECRET
      );
      expect(r, `${method} ${path}`).toMatchObject({ ip: EGRESS, forwarded: false });
    }
  });
});
