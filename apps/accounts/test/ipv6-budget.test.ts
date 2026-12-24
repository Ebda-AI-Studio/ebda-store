/** An IPv6 host owns a whole /64: every budget, not only the sign-in ones, counts it as one caller. */
import { describe, it, expect } from 'vitest';
import { env } from 'cloudflare:test';
import { call } from './helpers';
import { hit, PER_IP_ONLY } from '../src/throttle';

const admitted = async (name: string, keyOf: (ip: string) => string, ips: string[]) => {
  const out: boolean[] = [];
  for (const ip of ips) out.push((await hit(env.DB, keyOf(ip), ip, PER_IP_ONLY(name, 3))).ok);
  return out;
};
const inOne64 = [1, 2, 3, 4].map(i => `2001:db8:9:1::${i}`);

describe('address budgets', () => {
  it('refuses the fourth address of one /64 and admits another /64', async () => {
    expect(await admitted('v6', () => 'all', inOne64)).toEqual([true, true, true, false]);
    expect(await admitted('v6', () => 'all', ['2001:db8:9:2::1'])).toEqual([true]);
  });

  it('does the same when the caller keys on the address itself', async () => {
    const v4Limit = { name: 'own', perKey: 3, perIp: 60 };
    const out: boolean[] = [];
    for (const ip of inOne64) out.push((await hit(env.DB, ip, ip, v4Limit)).ok);
    expect(out).toEqual([true, true, true, false]);
  });

  it('keeps counting IPv4 by the exact address', async () => {
    const ips = [1, 2, 3, 4].map(i => `198.51.100.${i}`);
    expect(await admitted('v4', () => 'all', ips)).toEqual([true, true, true, true]);
  });

  it('holds on the forgot-password route', async () => {
    const codes: number[] = [];
    for (let i = 1; i <= 11; i++) {
      const res = await call('/password/forgot', {
        json: { email: `nobody${i}@example.com` },
        headers: { 'cf-connecting-ip': `2001:db8:9:3::${i.toString(16)}` },
      });
      codes.push(res.status);
    }
    expect(codes.slice(0, 10)).not.toContain(429);
    expect(codes[10]).toBe(429);
  });
});
