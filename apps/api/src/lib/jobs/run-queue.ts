/**
 * The `ebda-jobs` Queue consumer: runs `queue`-kind jobs (at most one step) and the DLQ.
 * Retries are the job's own `retries` (Inngest semantics: N retries = N+1 attempts) with the
 * queue's exponential delay; a NonRetriableError or the last failed attempt runs the failure
 * path (onFailure + `inngest/function.failed`) and acks. A gate that is busy re-sends the
 * message with a delay instead of burning an attempt.
 */
import logger from '../logger';
import { dispatchEventsToAll } from './dispatch';
import { decideRunForStore, guardedRun, reportRefusal, resolveRunStore } from './do-guard';
import { FREEZE_MAX_WAITS, FREEZE_PARK_SECONDS, writesFrozen } from './freeze';
import { reportJobFailure, runOnFailure } from './failure';
import {
  debounceClient,
  debounceFor,
  GATE_LEASE_TTL_MS,
  gateClient,
  gatesFor,
  type Gate,
} from './gate';
import { getJob } from './registry';
import { inlineStep, isNonRetriable } from './step-adapter';
import {
  isJobQueueMessage,
  isLegacyCronMessage,
  JOBS_DLQ_NAME,
  type JobQueueMessage,
  type LegacyCronMessage,
} from './start';
import { cfBindings } from '../../cf/bindings';
import { withSweepScope } from '../sweep-scope';
import { sendAlert } from '../../services/alerts.service';
import {
  applyAuditRetry,
  isAuditWriteRetry,
  parkDeadAuditRow,
  type AuditWriteRetryMessage,
} from '../../services/audit-sink';
import {
  applyStoreUpdateRetry,
  isStoreUpdateRetry,
  type StoreUpdateRetryMessage,
} from '../store-update-retry';
import { isPgCopyScrub, scrubPgCustomerCopy } from '../customer-pg-scrub';

const GATE_MAX_WAITS = 120;

export interface QueueMessageLike {
  id: string;
  body: unknown;
  attempts: number;
  ack(): void;
  retry(opts?: { delaySeconds?: number }): void;
}

export interface JobsBatchLike {
  queue: string;
  messages: ReadonlyArray<QueueMessageLike>;
}

/**
 * COST-LIMITS-1216: the platform allows 3 retries on ebda-jobs (was 10), so the backoff is longer to keep the SAME window against a provider outage:
 * 1 min, 5 min, 15 min (about 21 min in all; ten short retries used to span about 25 min). A first retry after one minute still rescues a carrier
 * blip quickly (a merchant watching a shipment), the later ones ride out an outage.
 */
// pq-allow(unused-export): asserted by tests/unit/cost-ceilings-config.test.ts
export const JOB_RETRY_DELAYS_SECONDS = [60, 300, 900] as const;
export function jobRetryDelaySeconds(attempts: number): number {
  const i = Math.max(1, attempts) - 1;
  return JOB_RETRY_DELAYS_SECONDS[Math.min(i, JOB_RETRY_DELAYS_SECONDS.length - 1)]!;
}

export async function handleJobsBatch(batch: JobsBatchLike): Promise<void> {
  for (const msg of batch.messages) {
    if (batch.queue === JOBS_DLQ_NAME) {
      await handleDeadLetter(msg);
      continue;
    }
    // One sweep scope per message (lib/sweep-scope.ts): a store-looping job reads the store directory once, not per store.
    await withSweepScope(() => handleOne(msg));
  }
}

async function handleOne(msg: QueueMessageLike): Promise<void> {
  // Write freeze (Ruling CF-JOBS-2): the Worker parks the whole batch first (cf/queue-freeze.ts); this is the same rule
  // for a message that reaches the handler anyway, so no path runs a job while frozen.
  if (writesFrozen()) {
    await parkFrozen(msg);
    return;
  }
  if (isLegacyCronMessage(msg.body)) {
    await runLegacyCron(msg, msg.body);
    return;
  }
  if (isStoreUpdateRetry(msg.body)) {
    await handleStoreUpdateRetry(msg, msg.body);
    return;
  }
  if (isPgCopyScrub(msg.body)) {
    // N-9: the erased customer's stale Postgres copy; idempotent, retried with backoff until the queue dead-letters it.
    try {
      await scrubPgCustomerCopy(msg.body.userId, msg.body.storeId);
      msg.ack();
    } catch (err) {
      logger.warn({ err, userId: msg.body.userId }, '[jobs] pg-copy-scrub failed, will retry');
      msg.retry({ delaySeconds: jobRetryDelaySeconds(msg.attempts) });
    }
    return;
  }
  if (isAuditWriteRetry(msg.body)) {
    await handleAuditRetry(msg, msg.body);
    return;
  }
  if (!isJobQueueMessage(msg.body)) {
    logger.error({ id: msg.id }, '[jobs] unreadable queue message dropped');
    msg.ack();
    return;
  }
  const body = msg.body;
  const def = getJob(body.fn);
  if (!def) {
    logger.error({ id: msg.id, job: body.fn }, '[jobs] message for an unknown job dropped');
    msg.ack();
    return;
  }
  const event = body.event;

  // A DO store's job that still reads/writes its Postgres tables does not run (Ruling CF-JOBS-1): alert, ack, no failure path.
  const decision = await decideRunForStore(def, await resolveRunStore(def, event));
  if (!decision.run) {
    await reportRefusal(def, event, msg.id, decision);
    msg.ack();
    return;
  }

  const deb = debounceFor(def, event);
  if (deb && body.debounceToken && !(await debounceClient.isLatest(deb, body.debounceToken))) {
    msg.ack();
    return;
  }

  const held: Array<{ gate: Gate; token: string }> = [];
  try {
    for (const gate of gatesFor(def, event)) {
      const token = await gateClient.acquire(gate, GATE_LEASE_TTL_MS);
      if (!token) {
        await release(held);
        await parkForGate(msg, body, gate);
        return;
      }
      held.push({ gate, token });
    }
    await guardedRun(def, event, () =>
      def.handler({
        event,
        step: inlineStep({ dispatch: dispatchEventsToAll }),
        runId: msg.id,
        attempt: msg.attempts - 1,
      })
    );
    msg.ack();
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    const retries = def.options.retries ?? 4;
    if (isNonRetriable(error) || msg.attempts > retries) {
      logger.error({ err: error, job: def.id, attempts: msg.attempts }, '[jobs] run failed');
      await runOnFailure(def, event, msg.id, error);
      await reportJobFailure(def, event, msg.id, error);
      msg.ack();
    } else {
      logger.warn({ err: error, job: def.id, attempt: msg.attempts }, '[jobs] failed, retrying');
      msg.retry({ delaySeconds: jobRetryDelaySeconds(msg.attempts) });
    }
  } finally {
    await release(held);
  }
}

/** Re-send the message later (no attempt spent); after 24 h of freeze it goes to the failure path, loudly. */
async function parkFrozen(msg: QueueMessageLike): Promise<void> {
  const body = msg.body as { frozenWaits?: number } | undefined;
  const waits = (body?.frozenWaits ?? 0) + 1;
  const q = cfBindings()?.JOBS_QUEUE;
  if (waits > FREEZE_MAX_WAITS || !q) {
    // No producer binding, or a day-long freeze: let the platform retry/DLQ path (which alerts) take over.
    msg.retry({ delaySeconds: FREEZE_PARK_SECONDS });
    return;
  }
  await q.send(
    { ...(msg.body as object), frozenWaits: waits },
    { contentType: 'json', delaySeconds: FREEZE_PARK_SECONDS }
  );
  msg.ack();
}

/** A rare legacy cron (cf/cron.ts CRON_SCHEDULE) that was parked during a freeze and now runs. */
async function runLegacyCron(msg: QueueMessageLike, body: LegacyCronMessage): Promise<void> {
  const { CRON_SCHEDULE } = await import('../../cf/cron.js');
  const job = CRON_SCHEDULE[body.cron]?.find(j => j.name === body.name);
  if (!job) {
    logger.error(
      { id: msg.id, name: body.name, cron: body.cron },
      '[jobs] parked legacy cron no longer exists, dropped'
    );
    msg.ack();
    return;
  }
  try {
    await job.run();
    msg.ack();
  } catch (err) {
    logger.error(
      { err, name: body.name, cron: body.cron },
      '[jobs] parked legacy cron failed, retrying'
    );
    if (msg.attempts > 4) msg.ack();
    else msg.retry({ delaySeconds: jobRetryDelaySeconds(msg.attempts) });
  }
}

async function release(held: Array<{ gate: Gate; token: string }>) {
  for (const h of held) {
    await gateClient
      .release(h.gate, h.token)
      .catch(err => logger.warn({ err }, '[jobs] gate release failed (lease will expire)'));
  }
}

/** A busy gate is not a failure: re-send later, up to ~2 h, without spending an attempt. */
async function parkForGate(msg: QueueMessageLike, body: JobQueueMessage, gate: Gate) {
  const waits = (body.waits ?? 0) + 1;
  if (waits > GATE_MAX_WAITS) {
    logger.error(
      { job: body.fn, gate: gate.gateId },
      '[jobs] gate never freed, dropping to failure path'
    );
    const def = getJob(body.fn)!;
    const error = new Error(
      `concurrency gate ${gate.gateId} not free after ${GATE_MAX_WAITS} waits`
    );
    await runOnFailure(def, body.event, msg.id, error);
    await reportJobFailure(def, body.event, msg.id, error);
    msg.ack();
    return;
  }
  const q = cfBindings()?.JOBS_QUEUE;
  if (!q) {
    msg.retry({ delaySeconds: 30 });
    return;
  }
  await q.send(
    { ...body, waits },
    { contentType: 'json', delaySeconds: Math.min(120, 10 * waits) }
  );
  msg.ack();
}

/** Retries exhausted at the platform level (a crash loop): same failure path, once. */
/**
 * A post-commit D1 / DO Store write that failed once (lib/store-update-retry.ts): re-sync the CURRENT committed state with backoff (Ruling NZ-D20); otherwise the delivery is retried until the queue dead-letters it (alerted there).
 */
async function handleStoreUpdateRetry(
  msg: QueueMessageLike,
  m: StoreUpdateRetryMessage
): Promise<void> {
  const out = await applyStoreUpdateRetry(m, {
    sync: async storeId => {
      const { syncStoreEntitlement } = await import('../repo-factory.js');
      await syncStoreEntitlement(storeId);
    },
  });
  if (out === 'done') msg.ack();
  else msg.retry({ delaySeconds: jobRetryDelaySeconds(msg.attempts) });
}

/** An audit row that could not be written inline (services/audit-sink.ts): retried with backoff, parked + paged at the DLQ. */
async function handleAuditRetry(msg: QueueMessageLike, m: AuditWriteRetryMessage): Promise<void> {
  const { replayAuditRowPg } = await import('../definer.js');
  const out = await applyAuditRetry(m, { pgInsert: replayAuditRowPg });
  if (out === 'done') msg.ack();
  else msg.retry({ delaySeconds: jobRetryDelaySeconds(msg.attempts) });
}

async function handleDeadLetter(msg: QueueMessageLike): Promise<void> {
  if (writesFrozen()) {
    msg.retry({ delaySeconds: 3600 });
    return;
  }
  if (isPgCopyScrub(msg.body)) {
    await sendAlert({
      level: 'p1',
      scope: 'platform',
      source: 'customer.erase.pg_copy_exhausted',
      title: 'Erased customer still has a Postgres copy: scrub retries exhausted',
      body: `user ${msg.body.userId} store ${msg.body.storeId}: scrub the users row, tokens and passkeys by hand.`,
      context: { userId: msg.body.userId, storeId: msg.body.storeId },
    }).catch(() => undefined);
    msg.ack();
    return;
  }
  if (isAuditWriteRetry(msg.body)) {
    await parkDeadAuditRow(msg.body.row);
    msg.ack();
    return;
  }
  if (isStoreUpdateRetry(msg.body)) {
    await sendAlert({
      level: 'p1',
      scope: 'platform',
      source: 'store.update.retry_exhausted',
      title: 'Store update retry exhausted: D1/DO still behind Postgres',
      body: `store ${msg.body.storeId}: re-sync its plan / billing / status to D1 and the StoreDO by hand.`,
      context: { storeId: msg.body.storeId },
    }).catch(() => undefined);
    msg.ack();
    return;
  }
  if (isJobQueueMessage(msg.body)) {
    const def = getJob(msg.body.fn);
    if (def) {
      const error = new Error('queue delivery attempts exhausted');
      await runOnFailure(def, msg.body.event, msg.id, error);
      await reportJobFailure(def, msg.body.event, msg.id, error);
    }
  }
  logger.error({ id: msg.id }, '[jobs] dead-lettered job processed');
  msg.ack();
}
