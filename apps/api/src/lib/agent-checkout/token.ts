import { createHmac, timingSafeEqual } from 'crypto';
import { derivedSecret } from '../derived-secret';

/**
 * Signed checkout-link token behind `/cart/from-wa?t=` for a shopper's AI assistant (Ruling AGENT-CHECKOUT-LINK-1).
 * Carries ONE store id plus product / variant ids and quantities and nothing else: no price (the cart is re-priced when the
 * shopper opens the link), no name, phone, address, note or buyer key. Domain separated (`agent-checkout:v1:`), so a Chat
 * link token cannot be replayed here and the other way round. Stateless: no row is created, nothing is held in stock.
 *   token = base64url(JSON payload) . base64url(HMAC-SHA256)
 */
// pq-allow(unused-export): test seam, the unit test reads the lifetime
export const AGENT_LINK_TTL_MS = 6 * 60 * 60 * 1000;
export const AGENT_LINK_MAX_LINES = 20;
export const AGENT_LINK_MAX_QTY = 99;

export interface AgentLinkLine {
  /** product id */
  p: string;
  /** variant id, when the product has variants */
  v?: string;
  /** quantity */
  q: number;
}
export interface AgentLinkPayload {
  /** the ONE store this link belongs to */
  s: string;
  i: AgentLinkLine[];
}

const mac = (body: string) =>
  createHmac('sha256', derivedSecret('ebda:agent-checkout-mac:v1'))
    .update(`agent-checkout:v1:${body}`)
    .digest();

export function signAgentLink(p: AgentLinkPayload, now: number = Date.now()): string {
  const body = Buffer.from(
    JSON.stringify({ ...p, exp: Math.floor((now + AGENT_LINK_TTL_MS) / 1000) })
  ).toString('base64url');
  return `${body}.${mac(body).toString('base64url')}`;
}

/** The payload of a genuine, unexpired token, else null. Never throws. */
export function verifyAgentLink(
  token: unknown,
  now: number = Date.now()
): (AgentLinkPayload & { exp: number }) | null {
  if (typeof token !== 'string' || token.length > 4000) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  try {
    const want = mac(body);
    const got = Buffer.from(sig, 'base64url');
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as AgentLinkPayload & {
      exp: number;
    };
    if (typeof p.exp !== 'number' || p.exp * 1000 <= now) return null;
    if (typeof p.s !== 'string' || !Array.isArray(p.i) || p.i.length > AGENT_LINK_MAX_LINES)
      return null;
    for (const l of p.i) {
      if (typeof l?.p !== 'string' || (l.v !== undefined && typeof l.v !== 'string')) return null;
      if (!Number.isInteger(l.q) || l.q < 1 || l.q > AGENT_LINK_MAX_QTY) return null;
    }
    return p;
  } catch {
    return null;
  }
}
