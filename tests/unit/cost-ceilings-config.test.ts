/**
 * COST-LIMITS-1216 PR-1: config-level ceilings. Each assertion fails when the ceiling is removed.
 *  - `ebda-jobs` retries 10 -> 3 (a poison message was ~11 invocations).
 *  - the abandoned-cart sweep runs every 30 minutes; payments-reconcile (money) stays every 15.
 */
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CRON_SCHEDULE } from '@api/cf/cron';
import { JOB_RETRY_DELAYS_SECONDS } from '@api/lib/jobs/run-queue';

const ROOT = join(__dirname, '..', '..');
const parsed = ts.parseConfigFileTextToJson(
  'wrangler.jsonc',
  readFileSync(join(ROOT, 'apps/api/wrangler.jsonc'), 'utf8')
);
const config = parsed.config as Record<string, any>;

describe('ebda-jobs retries', () => {
  it('the platform allows at most 3 retries and still dead-letters to ebda-jobs-dlq', () => {
    const c = (config.queues.consumers as Array<Record<string, any>>).find(
      x => x.queue === 'ebda-jobs'
    )!;
    expect(c.max_retries).toBeGreaterThan(0);
    expect(c.max_retries).toBeLessThanOrEqual(3);
    expect(c.dead_letter_queue).toBe('ebda-jobs-dlq');
  });
});

describe('ebda-jobs backoff keeps the outage window', () => {
  const consumer = () =>
    (config.queues.consumers as Array<Record<string, any>>).find(x => x.queue === 'ebda-jobs')!;
  it('one delay per platform retry, spanning 20 to 30 minutes in all (3 retries cover an outage as 10 short ones did)', () => {
    expect(JOB_RETRY_DELAYS_SECONDS).toHaveLength(consumer().max_retries);
    const total = JOB_RETRY_DELAYS_SECONDS.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(20 * 60);
    expect(total).toBeLessThanOrEqual(30 * 60);
  });
  it('the first retry stays quick (a merchant watching a shipment) and the last is the longest', () => {
    expect(JOB_RETRY_DELAYS_SECONDS[0]).toBeLessThanOrEqual(120);
    expect(JOB_RETRY_DELAYS_SECONDS[2]).toBeGreaterThan(JOB_RETRY_DELAYS_SECONDS[0]);
  });
});

describe('cron cadence', () => {
  const names = (cron: string) => (CRON_SCHEDULE[cron] ?? []).map(j => j.name);
  it('abandoned-cart runs every 30 minutes, not every 15', () => {
    expect(names('*/30 * * * *')).toContain('abandoned-cart');
    expect(names('*/15 * * * *')).not.toContain('abandoned-cart');
  });
  it('payments-reconcile and the deferred billing webhooks stay on the 15 minute cron', () => {
    expect(names('*/15 * * * *')).toEqual(
      expect.arrayContaining(['payments-reconcile', 'billing-deferred-webhooks'])
    );
  });
});
