/**
 * AGENT-CHECKOUT-LINK-1: the link token. Signed, expiring, one store, ids and quantities only; a Chat token is not an agent token.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@api/lib/derived-secret', () => ({ derivedSecret: () => Buffer.alloc(32, 9) }));

import { AGENT_LINK_TTL_MS, signAgentLink, verifyAgentLink } from '@api/lib/agent-checkout/token';
import { signCheckoutToken } from '@api/lib/wa/bridge/checkout-token';
import { tamper } from '../helpers/tamper';

const payload = { s: 'store-a', i: [{ p: 'p1', v: 'v1', q: 2 }] };
const T0 = 1_800_000_000_000;

describe('agent checkout link token', () => {
  it('round-trips and carries only the store, ids and quantities', () => {
    const t = signAgentLink(payload, T0);
    expect(verifyAgentLink(t, T0 + 1000)).toMatchObject(payload);
    const body = JSON.parse(Buffer.from(t.split('.')[0]!, 'base64url').toString());
    expect(Object.keys(body).sort()).toEqual(['exp', 'i', 's']);
  });

  it('expires after 6 hours', () => {
    const t = signAgentLink(payload, T0);
    expect(verifyAgentLink(t, T0 + AGENT_LINK_TTL_MS - 2000)).not.toBeNull();
    expect(verifyAgentLink(t, T0 + AGENT_LINK_TTL_MS + 2000)).toBeNull();
  });

  it('refuses a tampered body, a tampered signature and junk', () => {
    const t = signAgentLink(payload, T0);
    const [b, s] = t.split('.');
    const forged = Buffer.from(
      JSON.stringify({ s: 'store-b', i: payload.i, exp: Math.floor((T0 + 1e6) / 1000) })
    ).toString('base64url');
    expect(verifyAgentLink(`${forged}.${s}`, T0)).toBeNull();
    expect(verifyAgentLink(`${b}.${tamper(s!)}`, T0)).toBeNull();
    for (const junk of [undefined, null, 5, '', 'a.b.c', 'x'.repeat(5000)])
      expect(verifyAgentLink(junk, T0)).toBeNull();
  });

  it('a Chat checkout token is not an agent token', () => {
    const chat = signCheckoutToken(
      { storeId: 'store-a', items: [{ variantId: 'p1', quantity: 1 }], bk: 'k' },
      T0
    );
    expect(verifyAgentLink(chat, T0 + 1000)).toBeNull();
  });

  it('refuses out-of-range quantities even when correctly signed', () => {
    for (const q of [0, -1, 100, 1.5])
      expect(
        verifyAgentLink(signAgentLink({ s: 's', i: [{ p: 'p', q }] }, T0), T0 + 1000)
      ).toBeNull();
  });
});
