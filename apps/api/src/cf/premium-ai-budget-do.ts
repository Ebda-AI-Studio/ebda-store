import { DurableObject } from 'cloudflare:workers';
import { debitPremiumBudget, ensurePremiumBudgetStorage } from '@ebda-src/repo';
import { premiumShard, premiumShardCap, type PremiumClaim } from '../lib/ai/premium-budget';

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
    return this.ctx.storage.transactionSync(() =>
      debitPremiumBudget(this.ctx.storage.sql, c, day, premiumShardCap(c.platformCap, c.shard))
    );
  }
}
