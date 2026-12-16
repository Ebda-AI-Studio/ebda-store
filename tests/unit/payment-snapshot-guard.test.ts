import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PAYMENT_SNAPSHOT_FIELDS,
  restoreDataFrom,
  snapshotSubscription,
} from '../../apps/api/src/services/billing/payment-snapshot';

// A full void of a payment puts the subscription back to the snapshot taken when the payment was recorded (recordManualRefund). The snapshot is
// only as good as its field list: this guard fails when `recordManualPayment` writes a subscription field the snapshot does not capture, so a
// void can never forget a field the payment started writing (the four review rounds on the by-hand restore were all this class).
const SRC = readFileSync(
  join(__dirname, '../../apps/api/src/services/billing/account.service.ts'),
  'utf8'
);

/** the keys of the `const data = { ... };` object `recordManualPayment` writes to store_subscriptions */
function writtenKeys(): string[] {
  const start = SRC.indexOf('    const data = {\n      planCode: plan.code,');
  expect(
    start,
    'the subscription write object of recordManualPayment moved: update this guard'
  ).toBeGreaterThan(-1);
  const end = SRC.indexOf('\n    };', start);
  const body = SRC.slice(start + '    const data = {'.length, end);
  const keys = new Set<string>();
  // a top-level key sits at exactly 6 spaces of indent: `      key:` or the shorthand `      key,`
  for (const line of body.split('\n')) {
    const m = /^ {6}([A-Za-z]\w*)\s*[:,]/.exec(line);
    if (m) keys.add(m[1]);
  }
  return [...keys].sort();
}

describe('the payment snapshot captures every subscription field recordManualPayment writes', () => {
  it('written keys == snapshot keys', () => {
    expect(writtenKeys()).toEqual([...PAYMENT_SNAPSHOT_FIELDS].sort());
  });
  it('the snapshot is JSON-safe and restores to the same values (dates round-trip)', () => {
    const sub = {
      planCode: 'basic',
      status: 'active',
      billingInterval: 'monthly',
      currentPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
      currentPeriodEnd: new Date('2026-12-31T00:00:00.000Z'),
      billingAnchorDay: 1,
      trialEndsAt: null,
      pendingPlanCode: 'growth',
      pendingBillingInterval: 'yearly',
      cancelAtPeriodEnd: false,
      dunningAttempts: 0,
      nextRetryAt: null,
      billingMethod: 'instapay',
    };
    const snap = snapshotSubscription(sub);
    const restored = restoreDataFrom(JSON.parse(JSON.stringify(snap)));
    expect(restored).toEqual(sub);
    expect(restored?.pendingPlanCode).toBe('growth'); // the plan the merchant had chosen survives
  });
  it('a ledger row without a snapshot restores nothing', () => {
    expect(restoreDataFrom(undefined)).toBeNull();
    expect(restoreDataFrom({})).toBeNull();
    expect(snapshotSubscription(null)).toBeNull();
  });
});
