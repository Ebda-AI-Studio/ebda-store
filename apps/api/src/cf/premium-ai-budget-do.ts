import { DurableObject } from 'cloudflare:workers';
import {
  debitPremiumBudget,
  ensurePremiumBudgetStorage,
  expirePremiumBudgetIdentifiers,
  settlePremiumBudget,
} from '@ebda-src/repo';
import {
  premiumShard,
  premiumShardCap,
  type PremiumClaim,
  type PremiumSettle,
  type PremiumSettleResult,
} from '../lib/ai/premium-budget';

const DAY_MS = 86_400_000;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;

/** One independent shard partitions the platform allocation. Claiming a provider attempt is a one-way debit. */
export class PremiumAiBudget extends DurableObject {
  constructor(ctx: DurableObjectStateLike, env: unknown) {
    super(ctx, env);
    ensurePremiumBudgetStorage(this.ctx.storage.sql);
  }

  async claim(c: PremiumClaim): Promise<boolean> {
    const day = Math.floor(Date.now() / DAY_MS);
    if (
      c.day !== day ||
      !c.storeId ||
      !c.attemptId ||
      !positive(c.cost) ||
      !positive(c.platformCap) ||
      !positive(c.storeCap) ||
      c.storeCap > c.platformCap ||
      c.shard !== premiumShard(c.storeId)
    )
      return false;
    const expiresAt = (day + 1) * DAY_MS;
    if ((await this.ctx.storage.getAlarm()) !== expiresAt) {
      await this.ctx.storage.setAlarm(expiresAt);
    }
    // Do not record a prior day's claim if scheduling crossed the UTC boundary.
    if (Math.floor(Date.now() / DAY_MS) !== day) return false;
    return this.ctx.storage.transactionSync(() =>
      debitPremiumBudget(this.ctx.storage.sql, c, day, premiumShardCap(c.platformCap, c.shard))
    );
  }

  /** Settle one claim down to real usage. Only ever lowers counters; any doubt (day, shard, shape) leaves the reservation whole. */
  async settle(s: PremiumSettle): Promise<PremiumSettleResult> {
    const day = Math.floor(Date.now() / DAY_MS);
    if (s.day !== day || !s.storeId || !s.attemptId || s.shard !== premiumShard(s.storeId))
      return { status: 'stale', refund: 0, reserved: 0 };
    return this.ctx.storage.transactionSync(() =>
      settlePremiumBudget(this.ctx.storage.sql, s, day)
    );
  }

  async alarm(): Promise<void> {
    const day = Math.floor(Date.now() / DAY_MS);
    this.ctx.storage.transactionSync(() =>
      expirePremiumBudgetIdentifiers(this.ctx.storage.sql, day)
    );
  }
}
