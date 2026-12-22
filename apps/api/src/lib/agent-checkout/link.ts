/**
 * Agent checkout link (Ruling AGENT-CHECKOUT-LINK-1): a shopper's AI assistant, with NO store key, names products and gets back
 * a link. The shopper opens it, sees the total with delivery at checkout, picks cash or InstaPay and confirms. The agent never
 * places an order. The keyed `place_order` is untouched.
 *
 * Properties, each held by a test:
 *  - one store: the token names one store id and redeem refuses it under any other; every lookup carries `storeId`;
 *  - no stock hold: nothing is reserved when the link is made or opened; stock is checked when the shopper adds the lines
 *    and again at checkout;
 *  - no personal data: ids and quantities only, no price (the cart re-prices on open), no note, no name, no buyer key;
 *  - expiry: 6 hours; unguessable (HMAC-signed, tamper-proof); rate limited per caller and per store;
 *  - opening a link only ADDS lines to the shopper's own cart (never replaces or removes one) and is idempotent.
 */
import { storeRepo, storeDb } from '../repo-factory';
import { awaitingText, skippedLines } from '../cart-landed';
import { CartService } from '../../services/cart.service';
import { ipKeyGenerator } from 'express-rate-limit';
import { redis } from '../../services/redis.service';
import { AppError } from '../../middleware/error-handler';
import logger from '../logger';
import {
  AGENT_LINK_MAX_LINES,
  AGENT_LINK_MAX_QTY,
  signAgentLink,
  verifyAgentLink,
  type AgentLinkLine,
} from './token';

interface LinkRequestLine {
  productId: string;
  variantId?: string;
  quantity: number;
}

interface LinkPreviewLine {
  productId: string;
  variantId?: string;
  title: string;
  title_ar?: string;
  quantity: number;
  /** false when the shelf shows less stock than asked: nothing is reserved either way */
  inStock: boolean;
}

/** Calls per caller per hour and per store per hour. Counter store down or erroring = the call is refused (fail closed, see `takeAgentLinkQuota`). */
// pq-allow(unused-export): test seam, the workerd test reads the cap
export const LINK_CALLER_HOURLY_CAP = 20;
const LINK_STORE_HOURLY_CAP = 300;

const tooMany = () =>
  new AppError(429, 'RATE_LIMITED', 'Too many checkout links. Try again later.');

/**
 * The caller is counted and checked FIRST, the store only after, so one caller over its own limit cannot spend the store's
 * allowance. The caller key is the network the address belongs to (IPv6 /56 via `ipKeyGenerator`, as the other limiters), so a
 * range does not get a fresh allowance per address. No address at all is refused (one shared bucket would let one caller block
 * everybody). A counter store that is down or errors is refused too (anonymous cart creation fails closed), with a clear answer.
 */
export async function takeAgentLinkQuota(storeId: string, ip: string | undefined): Promise<void> {
  if (!ip)
    throw new AppError(400, 'CALLER_UNKNOWN', 'Cannot tell who is calling; no checkout link made.');
  if (!redis.isAvailable())
    throw new AppError(
      503,
      'LIMITER_UNAVAILABLE',
      'Checkout links are paused for a moment. Try again shortly.'
    );
  try {
    const perCaller = await redis.incrementFixedWindow(
      `agent-link:c:${storeId}:${ipKeyGenerator(ip)}`,
      3600
    );
    if (perCaller > LINK_CALLER_HOURLY_CAP) throw tooMany();
    const perStore = await redis.incrementFixedWindow(`agent-link:s:${storeId}`, 3600);
    if (perStore > LINK_STORE_HOURLY_CAP) throw tooMany();
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.warn({ err: (err as Error).message }, '[agent-link] limiter failed, refusing');
    throw new AppError(
      503,
      'LIMITER_UNAVAILABLE',
      'Checkout links are paused for a moment. Try again shortly.'
    );
  }
}

/** Why a line was refused, with what the assistant needs to repair it: the product's own variants when one must be chosen. */
interface RefusedLine {
  productId: string;
  reason: 'not_sold_here' | 'needs_variant' | 'unknown_variant';
  title?: string;
  variants?: Array<{ id: string; title: string }>;
}

type Resolved =
  | { ok: true; lines: AgentLinkLine[]; preview: LinkPreviewLine[] }
  | { ok: false; bad: RefusedLine[] };

/** Resolve requested lines against THIS store only. A line that is not sold here (unknown, deleted, inactive, wholesale-only, a
 *  variant of another product) is reported, never skipped silently. */
async function resolveLines(storeId: string, items: LinkRequestLine[]): Promise<Resolved> {
  const repo = await storeRepo(storeId);
  const productIds = [...new Set(items.map(i => i.productId))];
  const variantIds = items.map(i => i.variantId).filter((v): v is string => !!v);
  const products = await repo.db.product.findMany({
    where: { id: { in: productIds }, storeId, status: 'active', deletedAt: null },
    select: {
      id: true,
      name: true,
      nameAr: true,
      inventory: true,
      trackInventory: true,
      allowBackorder: true,
      audience: true,
      _count: { select: { variants: true } },
    },
  });
  const variants = variantIds.length
    ? await repo.db.productVariant.findMany({
        where: { id: { in: variantIds }, productId: { in: productIds }, isActive: true },
        select: {
          id: true,
          productId: true,
          title: true,
          inventory: true,
          allowBackorder: true,
        },
      })
    : [];
  const pById = new Map(
    products.filter(p => p.audience !== 'wholesale_only').map(p => [p.id, p] as const)
  );
  const vById = new Map(variants.map(v => [v.id, v] as const));
  const bad: RefusedLine[] = [];
  const lines: AgentLinkLine[] = [];
  const preview: LinkPreviewLine[] = [];
  for (const it of items) {
    const p = pById.get(it.productId);
    const v = it.variantId ? vById.get(it.variantId) : undefined;
    const needsVariant = p && p._count.variants > 0;
    if (!p || (it.variantId && (!v || v.productId !== p.id)) || (needsVariant && !it.variantId)) {
      bad.push(
        p
          ? {
              productId: p.id,
              reason: it.variantId ? 'unknown_variant' : 'needs_variant',
              title: p.name,
            }
          : { productId: it.productId, reason: 'not_sold_here' }
      );
      continue;
    }
    const stock = v ? v.inventory : p.inventory;
    const backorder = v ? v.allowBackorder || p.allowBackorder : p.allowBackorder;
    lines.push({ p: p.id, ...(v ? { v: v.id } : {}), q: it.quantity });
    preview.push({
      productId: p.id,
      ...(v ? { variantId: v.id } : {}),
      title: v?.title ? `${p.name} - ${v.title}` : p.name,
      ...(p.nameAr ? { title_ar: p.nameAr } : {}),
      quantity: it.quantity,
      inStock: !p.trackInventory || backorder || stock >= it.quantity,
    });
  }
  return bad.length ? { ok: false, bad } : { ok: true, lines, preview };
}

type MintResult =
  | { ok: true; token: string; preview: LinkPreviewLine[] }
  | { ok: false; bad: RefusedLine[]; invalid?: 'items' | 'quantity' };

/** The refusal in words: only the message of a tool error reaches the assistant, so it names each item and its variants. */
export function refusalText(r: { bad: RefusedLine[]; invalid?: 'items' | 'quantity' }): string {
  if (r.invalid === 'items') return `Send 1 to ${AGENT_LINK_MAX_LINES} items.`;
  if (r.invalid === 'quantity')
    return `Each item needs a whole quantity from 1 to ${AGENT_LINK_MAX_QTY} (the same item named twice is added up).`;
  return r.bad
    .map(b => {
      if (b.reason === 'not_sold_here')
        return `Product ${b.productId} is not sold by this store. Use search_products for the ids.`;
      const list = (b.variants ?? []).map(v => `${v.title} = ${v.id}`).join('; ');
      const why = b.reason === 'needs_variant' ? 'needs a variantId' : 'does not have that variant';
      return `Product ${b.productId} (${b.title}) ${why}. ${list ? `Choose one: ${list}.` : 'It has no variant on sale now.'}`;
    })
    .join(' ');
}

/** Validate the lines for this store and sign the link token. Writes nothing. */
export async function mintAgentCheckoutLink(
  storeId: string,
  items: LinkRequestLine[]
): Promise<MintResult> {
  if (items.length === 0 || items.length > AGENT_LINK_MAX_LINES)
    return { ok: false, bad: [], invalid: 'items' };
  if (
    items.some(
      i => !Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > AGENT_LINK_MAX_QTY
    )
  )
    return { ok: false, bad: [], invalid: 'quantity' };
  // The same product (and variant) named twice is ONE line: quantities add up, and the sum obeys the same limit.
  const merged = new Map<string, LinkRequestLine>();
  for (const it of items) {
    const key = `${it.productId}:${it.variantId ?? ''}`;
    const have = merged.get(key);
    merged.set(key, have ? { ...have, quantity: have.quantity + it.quantity } : { ...it });
  }
  const lines = [...merged.values()];
  if (lines.some(i => i.quantity > AGENT_LINK_MAX_QTY))
    return { ok: false, bad: [], invalid: 'quantity' };
  const r = await resolveLines(storeId, lines);
  if (!r.ok) {
    const choose = r.bad.filter(b => b.reason !== 'not_sold_here').map(b => b.productId);
    const options = choose.length
      ? await (
          await storeDb(storeId)
        ).productVariant.findMany({
          where: { productId: { in: choose }, isActive: true },
          select: { id: true, productId: true, title: true },
          take: 100,
        })
      : [];
    return {
      ok: false,
      bad: r.bad.map(b => {
        const variants = options.filter(v => v.productId === b.productId);
        return variants.length
          ? { ...b, variants: variants.map(v => ({ id: v.id, title: v.title })) }
          : b;
      }),
    };
  }
  return { ok: true, token: signAgentLink({ s: storeId, i: r.lines }), preview: r.preview };
}

type AgentRedeemResult =
  | {
      redeemed: true;
      added: number;
      unavailable: number;
      personalise?: Array<{ name: string; nameAr: string | null }>;
    }
  | { redeemed: false; reason: 'invalid' };

/**
 * Add the link's lines to THIS visitor's session cart. Add-only and idempotent: a line already in the cart is left as it is
 * (never replaced, never doubled), nothing is removed. A line that can no longer be bought is counted, not fatal.
 */
export async function redeemAgentCheckout(
  storeId: string,
  token: unknown,
  sessionId: string,
  customerId?: string
): Promise<AgentRedeemResult> {
  const p = verifyAgentLink(token);
  if (!p || p.s !== storeId) return { redeemed: false, reason: 'invalid' };
  const lock = `agent-link:open:${storeId}:${sessionId}`;
  const held = await takeOpening(lock);
  try {
    return await addLinkLines(storeId, token, sessionId, customerId);
  } finally {
    if (held) await redis.releaseLock(lock).catch(lockDown);
  }
}

const OPENING_TRIES = 20;
const OPENING_WAIT_MS = 250;
const OPENING_TTL_S = 30;

const lockDown = (err: unknown) =>
  logger.warn({ err: (err as Error).message }, '[agent-link] opening lock failed, going on');

/**
 * One opening of a link at a time per shopper cart: a second one waits (about 5 s at most), then finds the lines there
 * and adds nothing. The link must always open, so a lock service that is down, or a lock never freed, is passed by.
 */
async function takeOpening(lock: string): Promise<boolean> {
  try {
    for (let i = 0; i < OPENING_TRIES; i++) {
      if (await redis.acquireLock(lock, OPENING_TTL_S)) return true;
      await new Promise(done => setTimeout(done, OPENING_WAIT_MS));
    }
  } catch (err) {
    lockDown(err);
  }
  return false;
}

async function addLinkLines(
  storeId: string,
  token: unknown,
  sessionId: string,
  customerId?: string
): Promise<AgentRedeemResult> {
  const p = verifyAgentLink(token);
  if (!p || p.s !== storeId) return { redeemed: false, reason: 'invalid' };
  // Only "not found" may mean "unavailable". A real error (database busy) answers an error so the shopper can try again.
  const resolve = async (items: LinkRequestLine[]): Promise<Resolved> => {
    try {
      return await resolveLines(storeId, items);
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.warn({ err: (err as Error).message }, '[agent-link] open failed, asking to retry');
      throw new AppError(
        503,
        'TEMPORARY_ERROR',
        'Something went wrong. Please open the link again.'
      );
    }
  };
  const r = await resolve(p.i.map(l => ({ productId: l.p, variantId: l.v, quantity: l.q })));
  // Lines that fail to resolve now (deleted since): buy what still exists.
  let lines = p.i;
  let unavailable = 0;
  if (!r.ok) {
    lines = [];
    for (const l of p.i) {
      const one = await resolve([{ productId: l.p, variantId: l.v, quantity: l.q }]);
      if (one.ok) lines.push(l);
      else unavailable += 1;
    }
  }
  const db = await storeDb(storeId);
  const linesInCart = async () => {
    const mine = await db.cart.findFirst({ where: { storeId, sessionId }, select: { id: true } });
    return new Set(
      mine
        ? (
            await db.cartItem.findMany({
              where: { cartId: mine.id },
              select: { productId: true, variantId: true },
            })
          ).map(i => `${i.productId}:${i.variantId ?? ''}`)
        : []
    );
  };
  const have = await linesInCart();
  const missing = lines
    .filter(l => !have.has(`${l.p}:${l.v ?? ''}`))
    .map(l => ({ productId: l.p, variantId: l.v, quantity: l.q }));
  let added = 0;
  let skipped: typeof missing = [];
  if (missing.length > 0) {
    try {
      const cart = await CartService.addItems(storeId, sessionId, missing, customerId);
      skipped = skippedLines(cart, missing);
      added = missing.length - skipped.length;
      unavailable += skipped.length;
    } catch {
      // one line over stock must not drop the others: add line by line. The bulk add can fail after saving some lines,
      // so the cart is read again and the lines it saved are skipped. This covers a failed bulk add only, not two
      // openings of one link at the same moment.
      const saved = await linesInCart();
      for (const m of missing) {
        if (saved.has(`${m.productId}:${m.variantId ?? ''}`)) {
          added += 1;
          continue;
        }
        try {
          await CartService.addItem(
            storeId,
            sessionId,
            m.productId,
            m.quantity,
            customerId,
            m.variantId
          );
          added += 1;
        } catch {
          unavailable += 1;
          skipped.push(m);
        }
      }
    }
  }
  const personalise = await awaitingText(storeId, skipped);
  return {
    redeemed: true,
    added,
    unavailable,
    ...(personalise.length > 0 ? { personalise } : {}),
  };
}
