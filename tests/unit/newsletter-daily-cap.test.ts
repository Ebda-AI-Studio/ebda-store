/**
 * COST-LIMITS-1216: a newsletter broadcast spends the plan's daily email allowance (the campaign table), shared with campaigns and
 * cart-recovery mail. The second broadcast past the cap is 429 `NEWSLETTER_DAILY_CAP` and sends nothing; an unreachable counter fails closed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({
  counters: new Map<string, number>(),
  available: { value: true },
  fail: { value: false },
  cap: { value: 500 },
  others: { value: 0 },
  queued: { value: 0 },
}));

vi.mock('@api/services/redis.service', () => {
  const client = {
    pipeline() {
      const steps: Array<() => number> = [];
      const p = {
        incr(k: string) {
          steps.push(() => {
            h.counters.set(k, (h.counters.get(k) ?? 0) + 1);
            return h.counters.get(k)!;
          });
          return p;
        },
        expire() {
          steps.push(() => 1);
          return p;
        },
        async exec() {
          if (h.fail.value) throw new Error('DO down');
          return steps.map(s => [null, s()] as [null, number]);
        },
      };
      return p;
    },
    async decr(k: string) {
      h.counters.set(k, (h.counters.get(k) ?? 0) - 1);
      return h.counters.get(k)!;
    },
  };
  return { redis: { getClient: () => client, isAvailable: () => h.available.value } };
});
vi.mock('@api/services/campaign.service', () => ({
  storeCampaignDailyCap: async () => h.cap.value,
  sentInLast24h: async () => h.others.value,
  queuedForSendingCampaigns: async () => h.queued.value,
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { reserveBroadcastBudget } from '@api/lib/newsletter-daily-budget';

const NOW = new Date('2026-12-17T10:00:00Z');
const code = async (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { code?: string; statusCode?: number }) => `${e.statusCode}:${e.code}`
  );

beforeEach(() => {
  h.counters.clear();
  h.available.value = true;
  h.fail.value = false;
  h.cap.value = 500;
  h.others.value = 0;
  h.queued.value = 0;
});

describe('broadcast daily cap', () => {
  it('the second broadcast past the plan cap is 429 NEWSLETTER_DAILY_CAP', async () => {
    expect(await code(reserveBroadcastBudget('s1', 400, NOW))).toBe('ok');
    expect(await code(reserveBroadcastBudget('s1', 400, NOW))).toBe('429:NEWSLETTER_DAILY_CAP');
  });

  it('a refused broadcast gives its reservation back, so a smaller one still fits', async () => {
    await reserveBroadcastBudget('s1', 400, NOW);
    await code(reserveBroadcastBudget('s1', 400, NOW));
    expect(await code(reserveBroadcastBudget('s1', 100, NOW))).toBe('ok');
    expect(await code(reserveBroadcastBudget('s1', 10, NOW))).toBe('429:NEWSLETTER_DAILY_CAP');
  });

  it('what campaigns and cart reminders already sent today is taken off the same allowance', async () => {
    h.others.value = 450;
    expect(await code(reserveBroadcastBudget('s1', 100, NOW))).toBe('429:NEWSLETTER_DAILY_CAP');
    expect(await code(reserveBroadcastBudget('s1', 50, NOW))).toBe('ok');
  });

  it('recipients of a campaign still draining (queued) are reserved too, so a broadcast cannot stack on top of it', async () => {
    h.cap.value = 1000;
    h.queued.value = 700; // a 1000-recipient campaign has sent 300 of its list
    h.others.value = 300;
    expect(await code(reserveBroadcastBudget('s1', 400, NOW))).toBe('429:NEWSLETTER_DAILY_CAP');
    h.queued.value = 0;
    h.others.value = 300;
    expect(await code(reserveBroadcastBudget('s1', 400, NOW))).toBe('ok');
  });

  it('follows the plan table: a bigger plan allows more', async () => {
    h.cap.value = 5000;
    await reserveBroadcastBudget('s1', 400, NOW);
    expect(await code(reserveBroadcastBudget('s1', 400, NOW))).toBe('ok');
  });

  it('the counter is per store and per UTC day', async () => {
    await reserveBroadcastBudget('s1', 400, NOW);
    expect(await code(reserveBroadcastBudget('s2', 400, NOW))).toBe('ok');
    expect(await code(reserveBroadcastBudget('s1', 400, new Date('2026-12-18T00:01:00Z')))).toBe(
      'ok'
    );
  });

  it('refunding the emails that never went out frees their share', async () => {
    const b = await reserveBroadcastBudget('s1', 400, NOW);
    await b.refund(400);
    expect(await code(reserveBroadcastBudget('s1', 400, NOW))).toBe('ok');
  });

  it('both refusals carry Arabic and English text for the admin (details.messageAr / messageEn)', async () => {
    const ar = /[؀-ۿ]/;
    const cap = await reserveBroadcastBudget('s1', 600, NOW).catch(e => e);
    expect(cap.code).toBe('NEWSLETTER_DAILY_CAP');
    expect(cap.details.messageEn).toContain('500');
    expect(cap.details.messageAr).toMatch(ar);
    h.available.value = false;
    const down = await reserveBroadcastBudget('s1', 10, NOW).catch(e => e);
    expect(down.code).toBe('NEWSLETTER_BUDGET_UNAVAILABLE');
    expect(down.details.messageEn).toBeTruthy();
    expect(down.details.messageAr).toMatch(ar);
  });

  it('fails closed: no counter means no broadcast (503, nothing reserved)', async () => {
    h.available.value = false;
    expect(await code(reserveBroadcastBudget('s1', 10, NOW))).toBe(
      '503:NEWSLETTER_BUDGET_UNAVAILABLE'
    );
    h.available.value = true;
    h.fail.value = true;
    expect(await code(reserveBroadcastBudget('s1', 10, NOW))).toBe(
      '503:NEWSLETTER_BUDGET_UNAVAILABLE'
    );
  });
});

describe('wiring', () => {
  it('the broadcast reserves the budget before its first send (route and assistant tool share this function)', () => {
    const src = readFileSync(
      join(__dirname, '../../apps/api/src/services/newsletter-broadcast.service.ts'),
      'utf8'
    );
    const reserve = src.indexOf('reserveBroadcastBudget(storeId');
    expect(reserve).toBeGreaterThan(0);
    expect(reserve).toBeLessThan(src.indexOf('sendBrandedBatch('));
  });
});
