/**
 * Ruling BILLING-REMINDERS-REBUILD-1: `billing_reminders.kind` has NO database CHECK (migration 0013 rebuilt the table without one),
 * so the allowed kinds are held in CODE: BILLING_REMINDER_KINDS in @ebda/shared. This file is the guard, and it fails in two ways:
 *   1. WRITE: a kind outside the list is written. The writers refuse it before they insert (assertBillingReminderKind), nothing is
 *      written, and every writer calls the guard (a source scan fails if a createMany or INSERT is not preceded by it).
 *   2. DRIFT: the sender and the list disagree. The kinds the sender can produce (the payment kinds from reminderKindAt, the grace
 *      kinds passed to claimGraceStage anywhere in apps/api/src) must be EXACTLY the list: a kind the sender writes that is not in
 *      the list, or a list entry the sender never writes, is red.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  BILLING_GRACE_REMINDER_KINDS,
  BILLING_PAYMENT_REMINDER_KINDS,
  BILLING_REMINDER_KINDS,
} from '@ebda/shared';
import {
  assertBillingReminderKind,
  claimGraceStage,
  reminderKindAt,
} from '../../apps/api/src/services/billing/reminders.service';

const API_SRC = new URL('../../apps/api/src/', import.meta.url).pathname;
const sources = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(p);
    return e.name.endsWith('.ts') && !/\.test\.|__tests__/.test(p) ? [p] : [];
  });
const files = sources(API_SRC).map(f => ({ f, text: fs.readFileSync(f, 'utf8') }));

const tx = () => {
  const createMany = vi.fn(async () => ({ count: 1 }));
  return { createMany, tx: { billingReminder: { createMany } } as never };
};
const args = (kind: string) => ({
  storeId: 's1',
  subscriptionId: 'sub1',
  dueAt: new Date('2027-01-01T00:00:00Z'),
  kind: kind as never,
});

describe('WRITE: a reminder kind outside the shared list is never written', () => {
  it('claimGraceStage refuses an unknown kind and writes nothing', async () => {
    const { createMany, tx: t } = tx();
    await expect(claimGraceStage(t, args('bogus_stage'))).rejects.toThrow(/not one of/);
    await expect(claimGraceStage(t, args('d7-ish'))).rejects.toThrow(/not one of/);
    expect(createMany).not.toHaveBeenCalled();
  });

  it('every kind in the list is accepted and written once', async () => {
    for (const kind of BILLING_GRACE_REMINDER_KINDS) {
      const { createMany, tx: t } = tx();
      await expect(claimGraceStage(t, args(kind))).resolves.toBe(true);
      expect(createMany).toHaveBeenCalledTimes(1);
    }
    for (const kind of BILLING_REMINDER_KINDS)
      expect(() => assertBillingReminderKind(kind)).not.toThrow();
  });

  it('every writer is guarded: each createMany / INSERT on billing_reminders follows assertBillingReminderKind', () => {
    const writers: string[] = [];
    for (const { f, text } of files) {
      for (const m of text.matchAll(
        /billingReminder\.createMany\(|INSERT\s+(?:OR\s+\w+\s+)?INTO\s+"?billing_reminders"?/gi
      )) {
        writers.push(`${path.relative(API_SRC, f)}:${m.index}`);
        expect(
          text.slice(Math.max(0, m.index! - 1500), m.index!),
          `${path.relative(API_SRC, f)}: a billing_reminders write is not preceded by assertBillingReminderKind`
        ).toContain('assertBillingReminderKind(');
      }
    }
    expect(writers.length, 'the scan found the writers').toBeGreaterThanOrEqual(2);
  });
});

describe('DRIFT: the sender and the shared list are the same set', () => {
  it('the payment kinds reminderKindAt can return are exactly BILLING_PAYMENT_REMINDER_KINDS', () => {
    const now = new Date('2027-01-01T00:00:00Z');
    const produced = new Set<string>();
    for (let hours = -12; hours <= 8 * 24; hours++) {
      const k = reminderKindAt(new Date(now.getTime() + hours * 3_600_000), now);
      if (k) produced.add(k);
    }
    expect([...produced].sort()).toEqual([...BILLING_PAYMENT_REMINDER_KINDS].sort());
  });

  it('the grace kinds passed to claimGraceStage anywhere in apps/api/src are exactly BILLING_GRACE_REMINDER_KINDS', () => {
    const passed = new Set<string>();
    for (const { text } of files)
      for (const m of text.matchAll(/claimGraceStage\(\s*\w+,\s*\{[^}]*?\bkind:\s*'([a-z0-9_]+)'/g))
        passed.add(m[1]);
    expect(passed.size, 'the scan found the claimGraceStage callers').toBeGreaterThanOrEqual(2);
    expect([...passed].sort()).toEqual([...BILLING_GRACE_REMINDER_KINDS].sort());
  });

  it('the list itself has no duplicates and is the union of the payment and grace kinds', () => {
    expect(new Set(BILLING_REMINDER_KINDS).size).toBe(BILLING_REMINDER_KINDS.length);
    expect([...BILLING_REMINDER_KINDS].sort()).toEqual(
      [...BILLING_PAYMENT_REMINDER_KINDS, ...BILLING_GRACE_REMINDER_KINDS].sort()
    );
  });
});
