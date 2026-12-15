/**
 * TEST FIXTURE ONLY. The retired v1 client-address signature (`x-ebda-ssr-auth`): hex(HMAC-SHA256(secret,
 * "ebda-ssr-client-ip.v1\n" + address)). The storefront no longer sends it (register row 768) and the API strips it and
 * never believes it (store#1260); tests use this to model a CAPTURED legacy signature and prove it buys nothing.
 */
export async function signLegacyV1ClientIp(secret: string, ip: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, enc.encode('ebda-ssr-client-ip.v1\n' + ip))
  );
  return Array.from(mac, b => b.toString(16).padStart(2, '0')).join('');
}
