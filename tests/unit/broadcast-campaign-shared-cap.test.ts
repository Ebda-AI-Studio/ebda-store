/**
 * COST-LIMITS-1216 review fix: newsletter broadcasts and campaigns are ONE daily budget in BOTH directions. A broadcast already subtracted what
 * campaigns and cart mail sent; now campaigns (the reach check and the send job) also subtract what broadcasts reserved today.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const h = vi.hoisted(() => ({ counter: 0, available: true, throws: false }));

vi.mock('@api/services/redis.service', () => ({
  redis: {
    getClient: () => ({
      get: async () => {
        if (h.throws) throw new Error('DO down');
        return String(h.counter);
      },
    }),
    isAvailable: () => h.available,
  },
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({
    campaignRecipient: { count: async () => 30 },
    abandonedCart: { count: async () => 10 },
  }),
}));

import { broadcastSentToday } from '@api/lib/broadcast-counter';
import { sentTowardDailyCap } from '@api/services/campaign.service';

beforeEach(() => {
  h.counter = 0;
  h.available = true;
  h.throws = false;
});

describe('broadcast counter read', () => {
  it('counts recipients in blocks of 10; an empty, unreachable or failing counter reads as 0 (a campaign is never blocked by it)', async () => {
    h.counter = 12;
    expect(await broadcastSentToday('s1')).toBe(120);
    h.counter = 0;
    expect(await broadcastSentToday('s1')).toBe(0);
    h.available = false;
    h.counter = 12;
    expect(await broadcastSentToday('s1')).toBe(0);
    h.available = true;
    h.throws = true;
    expect(await broadcastSentToday('s1')).toBe(0);
  });
});

describe('campaigns count broadcasts', () => {
  it('the budget spent is campaign rows + cart mail + today broadcasts', async () => {
    h.counter = 5; // 50 recipients
    expect(await sentTowardDailyCap('s1')).toBe(30 + 10 + 50);
  });
  it('without a broadcast the number is the old one (campaign + cart)', async () => {
    expect(await sentTowardDailyCap('s1')).toBe(40);
  });
});

describe('wiring', () => {
  const read = (p: string) => readFileSync(p, 'utf8');
  it('the campaign reach check and the send job use the shared total, not the rows alone', () => {
    const svc = read('apps/api/src/services/campaign.service.ts');
    const job = read('apps/api/src/lib/inngest/functions/campaign-send.ts');
    expect(svc).toMatch(/sentTowardDailyCap\(storeId\),\s*\n\s*storeCampaignDailyCap/);
    expect(job).toContain('() => sentTowardDailyCap(storeId)');
  });
});
