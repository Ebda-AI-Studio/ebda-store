/**
 * Before a second payment opens for an order, ask the payment company about the earlier attempt
 * (PAY-CHECK-BEFORE-RETRY-1222): paid = finish the order; not confirmed = open nothing; failed = open the new one.
 *
 * Our own row is never enough: a row recorded `failed` can have been paid since, so every online attempt is asked.
 * Refusing is the safe answer for every case the company cannot settle. It lasts while the earlier link lives: the same
 * link is offered again, and a link that is dead or past its end stops counting. A link whose end we do not know (Geidea)
 * keeps counting for as long as the company gives no final answer; the daily sweep skips an order it cannot ask about.
 *
 * This makes a double payment rarer, not impossible: a link the company calls `failed` may still accept another try.
 */
import { randomUUID } from 'node:crypto';
import { runInTenantContext, withStore } from '@ebda/database';
import { AppError } from '../middleware/error-handler';
import logger from '../lib/logger';
import { paymentRefusal } from '../lib/order-payable';
import { tellMerchantOfOnlineOnCash } from '../lib/online-on-cash-notify';
import { storeDb, storeMoney } from '../lib/repo-factory';
import { redis } from './redis.service';
import { sendAlert } from './alerts.service';
import { confirmPaymentFromProviderStatus } from './payment-confirm.service';
import { PaymentService } from './payment-providers/payment.factory';
import { toProviderCredentials } from './payment-providers/credentials';
import { PAYMOB_MAX_EXPIRATION_SECONDS } from './payment-providers/paymob.provider';

/** Longer than the check (below) plus the provider call that opens the new payment. */
const LOCK_TTL_SECONDS = 120;
/** One limit for all the questions about one order; over it, the answer is "not confirmed". */
// pq-allow(unused-export): test seam, imported by tests/unit/payment-pay-check.test.ts ("no answer in time")
export const CHECK_DEADLINE_MS = 25_000;
/** Kashier's session when the caller gives no expiry. */
const KASHIER_SESSION_MS = 60 * 60_000;
/** Clock difference between us and the company, on top of a link's own end time. */
const EXPIRY_MARGIN_MS = 5 * 60_000;

/** Providers with nobody to ask. */
const OFFLINE = new Set(['cod', 'instapay']);
const SETTLED = new Set(['completed', 'refunded', 'partially_refunded', 'disputed']);
const DEAD = new Set(['failed', 'cancelled', 'expired']);
/** The company was never paid through this link, as far as it can say. */
const NEVER_PAID = new Set(['PAYMENT_NOT_FOUND', 'PAYMENT_NOT_CAPTURED', 'STATUS_NOT_SUPPORTED']);
/** We cannot call the company at all. */
const NOT_SET_UP = new Set(['PAYMENT_PROVIDER_NOT_CONFIGURED', 'PROVIDER_MISCONFIGURED']);

export interface Attempt {
  id: string;
  provider: string;
  status: string;
  transactionId: string;
  amount: number;
  currency: string;
  metadata: unknown;
  paymentUrl: string | null;
  createdAt: Date;
}

interface EarlierAttempts {
  /** Not paid and not dead: nothing new may open beside these. */
  waiting: Attempt[];
  /** References the company says are finished: their links are never offered again. */
  dead: Set<string>;
  /** What the order still owes online; an old link for another amount is not offered. */
  due: number | null;
}

export interface PayLock {
  /** `held` = another request is paying this order now. `down` = the lock store cannot be reached. */
  state: 'mine' | 'held' | 'down';
  release(): Promise<void>;
}

export const paymentNotConfirmed = (): AppError =>
  new AppError(
    409,
    'PAYMENT_NOT_CONFIRMED',
    'Your earlier payment is not confirmed yet, so no new payment was opened. Try again in a few minutes or contact the store.'
  );

/** A second tap while the first is still opening: nothing is known about an earlier payment, so it is not mentioned. */
const paymentInProgress = (): AppError =>
  new AppError(
    409,
    'PAYMENT_IN_PROGRESS',
    'This order is being processed. Wait a moment and try again.'
  );

const alreadyPaid = (): AppError =>
  new AppError(409, 'ORDER_ALREADY_PAID', 'This order has already been paid');

const noop = async (): Promise<void> => {};

/** One payment opening per order at a time. The caller releases it in a `finally`. */
export async function claimPayLock(storeId: string, orderId: string): Promise<PayLock> {
  const client = redis.getClient();
  if (!client || !redis.isAvailable()) return { state: 'down', release: noop };
  const key = `pay-open:${storeId}:${orderId}`;
  const token = randomUUID();
  try {
    if ((await client.set(key, token, 'EX', LOCK_TTL_SECONDS, 'NX')) !== 'OK')
      return { state: 'held', release: noop };
  } catch (err) {
    logger.warn({ err, storeId, orderId }, '[pay-check] lock store unreachable');
    return { state: 'down', release: noop };
  }
  return {
    state: 'mine',
    async release() {
      try {
        // never another request's lock: ours may have expired and been taken
        if ((await client.get(key)) === token) await client.del(key);
      } catch (err) {
        logger.warn({ err, storeId, orderId }, '[pay-check] lock not released; it expires alone');
      }
    },
  };
}

/** When the attempt's link stops taking money; null = unknown. */
function linkEnd(a: Attempt): number | null {
  const stated = (a.metadata as { instruction?: { expiresAt?: string | Date } } | null)?.instruction
    ?.expiresAt;
  const at = stated ? new Date(stated).getTime() : Number.NaN;
  if (!Number.isNaN(at)) return at;
  const made = new Date(a.createdAt).getTime();
  if (a.provider === 'kashier') return made + KASHIER_SESSION_MS;
  if (a.provider === 'paymob') return made + PAYMOB_MAX_EXPIRATION_SECONDS * 1000;
  return null;
}

const ended = (a: Attempt): boolean => {
  const end = linkEnd(a);
  return end !== null && Date.now() > end + EXPIRY_MARGIN_MS;
};

/**
 * True only when the store's setup was read and is gone, off or keyless; a read or a decrypt that fails proves nothing.
 * The key is read as the payment factory reads it: merchants' keys live in the encrypted `credentials` blob.
 */
async function setupGone(storeId: string, attempt: Attempt): Promise<boolean> {
  try {
    const row = await withStore(storeId, async () =>
      (await storeDb(storeId)).paymentConfig.findFirst({
        where: { storeId, provider: attempt.provider },
        select: {
          provider: true,
          isEnabled: true,
          testMode: true,
          credentials: true,
          settings: true,
          fixedFee: true,
          apiKey: true,
          secretKey: true,
          merchantId: true,
          webhookSecret: true,
        },
      })
    );
    if (!row?.isEnabled) return true;
    return !toProviderCredentials({ ...row, fixedFee: Number(row.fixedFee ?? 0) }).apiKey;
  } catch (err) {
    logger.warn({ err, storeId, paymentId: attempt.id }, '[pay-check] could not read the setup');
    return false;
  }
}

type Answer = Awaited<ReturnType<typeof PaymentService.getPaymentStatus>>;
type Asked =
  | { attempt: Attempt; verdict: 'paid'; answer: Answer }
  | {
      attempt: Attempt;
      verdict: 'dead' | 'money_back' | 'wait';
      /** Over without an answer: the company can never be asked. */
      unanswered?: boolean;
    };

async function ask(storeId: string, attempt: Attempt): Promise<Asked> {
  let answer: Answer;
  try {
    answer = await PaymentService.getPaymentStatus(
      attempt.transactionId,
      attempt.provider as Parameters<typeof PaymentService.getPaymentStatus>[1],
      storeId
    );
  } catch (err) {
    const code = (err as { code?: string }).code ?? '';
    // "Nobody has paid it" and "cannot be asked" say nothing about the link: only its own end time does.
    const linkOver = ended(attempt);
    const neverPaid = linkOver && NEVER_PAID.has(code);
    // PAY-CHECK-BROKEN-KEY-1222: the company can never be asked (key missing or refused, or switched off here). A slow,
    // 5xx or unclear answer is not this and keeps blocking.
    const cannotAsk =
      linkOver &&
      !neverPaid &&
      ((err as { keyProblem?: boolean }).keyProblem === true ||
        (NOT_SET_UP.has(code) && (await setupGone(storeId, attempt))));
    const over = neverPaid || cannotAsk;
    logger.warn(
      { err, storeId, paymentId: attempt.id, provider: attempt.provider, over },
      '[pay-check] no status answer for an earlier attempt'
    );
    return { attempt, verdict: over ? 'dead' : 'wait', ...(cannotAsk && { unanswered: true }) };
  }
  if (answer.status === 'completed') return { attempt, verdict: 'paid', answer };
  if (DEAD.has(answer.status)) return { attempt, verdict: 'dead' };
  if (['refunded', 'partially_refunded', 'disputed'].includes(answer.status))
    return { attempt, verdict: 'money_back' };
  // "pending" is also what an abandoned link answers for ever; `processing` may hold money and keeps counting
  return { attempt, verdict: answer.status === 'pending' && ended(attempt) ? 'dead' : 'wait' };
}

async function askAll(storeId: string, attempts: Attempt[]): Promise<Asked[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'late'>(resolve => {
    timer = setTimeout(() => resolve('late'), CHECK_DEADLINE_MS);
  });
  try {
    return await Promise.all(
      attempts.map(async attempt => {
        const out = await Promise.race([ask(storeId, attempt), deadline]);
        return out === 'late' ? { attempt, verdict: 'wait' as const } : out;
      })
    );
  } finally {
    clearTimeout(timer);
  }
}

const readOrder = (storeId: string, orderId: string) =>
  withStore(storeId, async () =>
    (await storeDb(storeId)).order.findFirst({
      where: { id: orderId, storeId },
      select: {
        id: true,
        storeId: true,
        status: true,
        paymentStatus: true,
        orderNumber: true,
        total: true,
        walletAmount: true,
        locale: true,
      },
    })
  );

function alertPerson(storeId: string, orderId: string, paymentId: string, what: string): void {
  logger.error({ storeId, orderId, paymentId }, `[pay-check] ${what}`);
  void sendAlert({
    level: 'p1',
    scope: 'store',
    store: { id: storeId, name: storeId },
    source: 'payment.pay_check',
    title: 'payment.pay_check',
    body: `Order ${orderId}, payment ${paymentId}: ${what}. No new payment was opened.`,
    context: { orderId, paymentId },
  }).catch(() => undefined);
}

/**
 * A new payment may now open although the company never answered. The old row is not touched, so a late payment is still
 * recorded; the merchant is told once per order (the notifier's own marker). Never blocks the shopper.
 */
async function noteUnanswered(
  storeId: string,
  orderId: string,
  attempts: Attempt[]
): Promise<void> {
  logger.warn(
    { storeId, orderId, paymentIds: attempts.map(a => a.id) },
    '[pay-check] earlier attempts were left unanswered'
  );
  try {
    const order = await readOrder(storeId, orderId);
    await tellMerchantOfOnlineOnCash(storeId, [
      {
        kind: 'unchecked_earlier_payment',
        orderId,
        context: {
          orderNumber: order?.orderNumber,
          // one message, so it names every payment the merchant has to look up
          reference: attempts.map(a => a.transactionId).join(', '),
        },
      },
    ]);
  } catch (err) {
    logger.warn({ err, storeId, orderId }, '[pay-check] could not tell the merchant');
  }
}

/** The company says paid: record it the way the hourly and daily checks do, then answer from what the order says now. */
async function finishPaidOrder(
  storeId: string,
  orderId: string,
  attempt: Attempt,
  answer: Answer
): Promise<never> {
  try {
    const order = await readOrder(storeId, orderId);
    if (order) {
      const input = {
        payment: attempt,
        order,
        providerStatus: answer,
        source: 'pay_retry' as const,
        triggeredByUserId: null,
      };
      // a store on its Durable Object settles inside its own object, with no transaction here
      if (await storeMoney(storeId)) await confirmPaymentFromProviderStatus(input);
      else await runInTenantContext(storeId, () => confirmPaymentFromProviderStatus(input));
    }
  } catch (err) {
    if ((err as { code?: string }).code === 'INVALID_STATUS_TRANSITION')
      alertPerson(storeId, orderId, attempt.id, 'the company says paid on a closed order');
    else logger.error({ err, storeId, orderId }, '[pay-check] could not record a paid attempt');
    throw paymentNotConfirmed();
  }
  // held for a wrong amount leaves the order unpaid: that is not "already paid"
  const after = await readOrder(storeId, orderId);
  throw after?.paymentStatus === 'paid' ? alreadyPaid() : paymentNotConfirmed();
}

/**
 * Throws `ORDER_ALREADY_PAID` or `PAYMENT_NOT_CONFIRMED` when nothing may open; else says which earlier links are
 * still alive. Call it while holding `lock`, before any order is rolled back on failure.
 */
export async function checkEarlierAttempts(
  storeId: string,
  orderId: string,
  lock: PayLock
): Promise<EarlierAttempts> {
  if (lock.state === 'held') throw paymentInProgress();
  const rows = await withStore(storeId, async () =>
    (await storeDb(storeId)).payment.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
    })
  );
  const attempts = (rows as unknown as Attempt[]).filter(
    r => !OFFLINE.has(r.provider) && Boolean(r.transactionId)
  );
  if (attempts.length === 0) return { waiting: [], dead: new Set(), due: null };
  if (attempts.some(a => SETTLED.has(a.status))) throw alreadyPaid();
  if (attempts.some(a => (a.metadata as { amountMismatch?: unknown } | null)?.amountMismatch))
    throw paymentNotConfirmed();

  const asked = await askAll(storeId, attempts);
  const [paid, second] = asked.filter(a => a.verdict === 'paid');
  if (second)
    alertPerson(storeId, orderId, second.attempt.id, 'the company reports the order paid twice');
  if (paid?.verdict === 'paid') await finishPaidOrder(storeId, orderId, paid.attempt, paid.answer);
  const back = asked.find(a => a.verdict === 'money_back');
  if (back) {
    alertPerson(storeId, orderId, back.attempt.id, 'the company reports money given back');
    throw paymentNotConfirmed();
  }
  const waiting = asked.filter(a => a.verdict === 'wait').map(a => a.attempt);
  const dead = new Set(asked.filter(a => a.verdict === 'dead').map(a => a.attempt.transactionId));
  // Without the lock two taps cannot be told apart, so nothing NEW may open beside an earlier attempt. A waiting link may
  // still be handed back: that opens nothing. A first payment (above) goes on without the lock.
  if (waiting.length === 0 && lock.state === 'down') throw paymentNotConfirmed();
  if (waiting.length === 0) {
    const unanswered = asked.flatMap(a =>
      a.verdict !== 'paid' && a.unanswered ? [a.attempt] : []
    );
    if (unanswered.length > 0) await noteUnanswered(storeId, orderId, unanswered);
    return { waiting, dead, due: null };
  }
  // read again, after the questions: a closed order gets no link back, and none of the callers' own reads is this fresh
  const order = await readOrder(storeId, orderId);
  const refusal = order ? paymentRefusal(order) : null;
  if (refusal) throw new AppError(409, refusal.code, refusal.message);
  return { waiting, dead, due: order ? order.total - (order.walletAmount ?? 0) : null };
}

/** The live link of a waiting attempt of this provider: offering it again opens nothing new. */
export function sameLink(earlier: EarlierAttempts, provider: string | undefined) {
  for (const a of earlier.waiting) {
    const instruction = (a.metadata as { instruction?: { kind?: string } } | null)?.instruction;
    const end = linkEnd(a);
    // past its own end the link is dead for the shopper, though its answer may still be on the way
    if (end !== null && Date.now() > end) continue;
    if (a.provider === provider && a.amount === earlier.due && (a.paymentUrl || instruction))
      return {
        paymentId: a.id,
        endsAt: end,
        data: {
          transactionId: a.transactionId,
          paymentUrl: a.paymentUrl ?? '',
          ...(instruction ? { instruction } : {}),
          provider: a.provider,
        },
      };
  }
  return null;
}
