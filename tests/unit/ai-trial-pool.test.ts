/**
 * The AI pool trial stores draw from (fake-store hardening): bounded per UTC day across all trials, with a per-store
 * ceiling on top, so a fake trial cannot eat the platform day every paying merchant shares. The counter fails OPEN.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
  count: 0,
  reads: 0,
  expirations: 0,
  available: true,
  client: true,
  throws: false,
}));

vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: {
    isAvailable: () => h.available,
    getClient: () =>
      h.client
        ? {
            incr: async () => {
              if (h.throws) throw new Error('redis down');
              h.count += 1;
              return h.count;
            },
            get: async () => {
              if (h.throws) throw new Error('redis down');
              h.reads += 1;
              return h.count === 0 ? null : String(h.count);
            },
            expire: async () => ++h.expirations,
          }
        : null,
  },
}));

import {
  previewTrialPoolSlot,
  takeTrialPoolSlot,
  trialAiPoolDailyCap,
  trialAiStoreDailyCap,
} from '../../apps/api/src/lib/ai-trial-pool';

const originalEnv = { ...process.env };
beforeEach(() => {
  h.count = 0;
  h.reads = 0;
  h.expirations = 0;
  h.available = true;
  h.client = true;
  h.throws = false;
  delete process.env.TRIAL_AI_POOL_DAILY_CAP;
  delete process.env.TRIAL_AI_STORE_DAILY_CAP;
});
afterEach(() => {
  process.env = { ...originalEnv };
});

describe('trial pool', () => {
  it('defaults: 450 a day across all trials, 60 for one trial store', () => {
    expect(trialAiPoolDailyCap()).toBe(450);
    expect(trialAiStoreDailyCap()).toBe(60);
  });

  it('hands out the pool up to the cap and refuses past it', async () => {
    process.env.TRIAL_AI_POOL_DAILY_CAP = '3';
    const verdicts = [];
    for (let i = 0; i < 4; i++) verdicts.push(await takeTrialPoolSlot());
    expect(verdicts.map(v => v.allowed)).toEqual([true, true, true, false]);
    expect(verdicts[3].used).toBe(4);
  });

  it('reads capacity without incrementing or refreshing the counter', async () => {
    process.env.TRIAL_AI_POOL_DAILY_CAP = '1';
    expect(await previewTrialPoolSlot()).toEqual({ allowed: true, used: 0 });
    expect(h.count).toBe(0);
    expect(h.expirations).toBe(0);
    expect(await takeTrialPoolSlot()).toEqual({ allowed: true, used: 1 });
    expect(await previewTrialPoolSlot()).toEqual({ allowed: false, used: 1 });
    expect(h.count).toBe(1);
    expect(h.expirations).toBe(1);
    expect(h.reads).toBe(2);
  });

  it('defers the preview if the trial pool cannot be read', async () => {
    h.available = false;
    expect(await previewTrialPoolSlot()).toEqual({ allowed: false, used: null });
    h.available = true;
    h.throws = true;
    expect(await previewTrialPoolSlot()).toEqual({ allowed: false, used: null });
  });

  it('fails OPEN when Redis is unavailable, when there is no client, and when the counter throws', async () => {
    h.available = false;
    expect(await takeTrialPoolSlot()).toEqual({ allowed: true, used: null });
    h.available = true;
    h.client = false;
    expect(await takeTrialPoolSlot()).toEqual({ allowed: true, used: null });
    h.client = true;
    h.throws = true;
    expect(await takeTrialPoolSlot()).toEqual({ allowed: true, used: null });
  });
});
