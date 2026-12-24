import { invalidateStoreProductCaches } from '../lib/public-cache';
import { Prisma, withStore } from '@ebda/database';
import {
  FeatureKey,
  FEATURE_KEYS_ARRAY,
  LOCKED_FEATURES,
  PLAN_BASELINE,
  isOverrideExpired,
  type StorePlan,
} from '@ebda/shared';
import { AppError } from '../middleware/error-handler';
import { redis } from './redis.service';
import { bustStoreCaches } from './store.service';
import logger from '../lib/logger';
import { retryOnWriteConflict } from '../lib/db-retry';
import { syncSubscriptionFromLegacyPlan } from './plan-sync';
import { automationFlagsFromRows, getAutomationFlags } from './plan-entitlements';
import { platformDb } from '../lib/platform-db';
import { postgresRemovedOnThisWorker } from '../lib/postgres-present';
import { currentSweepScope, forgetSweepMemo, seedSweepMemo } from '../lib/sweep-scope';
import { readStorePlan } from '../lib/store-plan';
import { SharedFlight } from '../lib/shared-flight';
import { storeRepo, storeUpdate } from '../lib/repo-factory';
import { activeAddons, activeAddonTermsForStores } from './billing/addon-grant';
import { ADDON_CATALOG } from './billing/addon-catalog';

// Versioned namespace (2026-09-25, customer wallet D1). The release that wired
// behaviour to the previously hidden `customer_wallet` key also resets a stale
// enabled override for it to false (migration 20260925150000_customer_wallet).
// A map cached by the previous release would keep that `true` alive for up to
// CACHE_TTL after the reset, switching the wallet on for a live store; a new
// namespace guarantees the first read after deploy is resolved from the DB.
// One cold miss per store.
//
// `v3`, not `v2`: the email-campaigns release (PR #1939) bumps the same prefix
// to `features:store:v2:` for the same reason, and whichever of the two merges
// second must still land on a namespace the other never wrote. Any future
// release that repeats this shape bumps to the next unused version.
const CACHE_PREFIX = 'features:store:v3:';
const CACHE_TTL = 300; // 5 minutes

// Prisma's connection-level failures: P1001 "Can't reach database server",
// P1002 "timed out", P1017 "Server has closed the connection." On Neon's
// pooler these are transient — a dropped idle connection or a compute blip —
// and EBDA-API-2D / 2E were each a single one of them 500ing
// `GET /public/store/resolve` from inside `readFromDb`. One retry on a FRESH
// transaction (`withStore` opens its own when there is no ambient one, so a dead connection is not
// reused) absorbs them. Deliberately NOT a stale-value fallback: this map gates
// paid features, so a second failure still throws (fail closed) instead of
// serving a map that might say ON for something that was turned off.
const CONNECTION_FAILURE_CODES = ['P1001', 'P1002', 'P1017'];
const DB_READ_RETRY = {
  retries: 1,
  baseDelayMs: 100,
  extraRetryCodes: CONNECTION_FAILURE_CODES,
};

// Issue 1991: during a SUSTAINED outage the retry above doubled the connection
// attempts on the hottest read (store resolve, every add-to-cart) exactly when
// the database is struggling. After a read whose retry also failed on a
// connection error, retries are suspended for this window: every read still
// makes its ONE attempt (so recovery is seen at once — no fail-fast sentinel
// that would keep failing after the database is back), it just stops paying
// for a second one. Process-wide, not per store: the outage is.
const RETRY_SUSPEND_AFTER_OUTAGE_MS = 5_000;

function isConnectionFailure(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { code?: unknown; errorCode?: unknown };
  return [e.code, e.errorCode].some(
    c => typeof c === 'string' && CONNECTION_FAILURE_CODES.includes(c)
  );
}

/** Seconds a cached feature map may live: the TTL, cut short at the soonest running paid term end (min 1 s). */
export function ttlFor(soonestAddonEnd: Date | null, nowMs: number): number {
  if (!soonestAddonEnd) return CACHE_TTL;
  const left = Math.ceil((soonestAddonEnd.getTime() - nowMs) / 1000);
  return Math.max(1, Math.min(CACHE_TTL, left));
}

function addonFeatureKeys(running: Array<{ sku: string }>): string[] {
  return running.flatMap(r => {
    const k = ADDON_CATALOG[r.sku]?.featureKey;
    return k ? [k] : [];
  });
}

class FeatureService {
  /**
   * In-process single-flight registry, keyed by storeId. When a store's
   * feature map is a cold miss on both the Redis cache AND this map, the
   * FIRST caller's `readFromDb()` + `writeToCache()` runs while every
   * concurrent caller for the SAME store awaits the same promise instead
   * of each issuing its own `Store` + `StoreFeature` DB read. Mirrors the
   * `inFlight` pattern in `lib/public-cache.ts` — this service predates
   * that helper and didn't reuse it, which left the one genuinely hot,
   * uncoalesced call site (`cart.service.ts`'s add-to-cart backorder
   * check) exposed to a TTL-boundary herd (M1, see
   * docs/audits/2026-07-13-cache-stampede.md).
   */
  private inFlight = new SharedFlight<Record<FeatureKey, boolean>>();

  /** When a read last failed on a connection error AFTER its retry (issue 1991). */
  private connectionOutageAt = 0;

  // ==========================================
  // Cache Helpers
  // ==========================================

  private cacheKey(storeId: string): string {
    return `${CACHE_PREFIX}${storeId}`;
  }

  private async readFromCache(storeId: string): Promise<Record<FeatureKey, boolean> | null> {
    // In test environments, always read from DB. Integration tests write
    // StoreFeature rows directly via Prisma (bypassing the service's
    // invalidateCache call), so the Redis cache can hold stale values
    // across test cases within the same describe block. Skipping the
    // cache here keeps integration test assertions deterministic while
    // preserving the 300-second TTL in production.
    if (process.env.NODE_ENV === 'test') return null;
    try {
      const cached = await redis.get<Record<FeatureKey, boolean>>(this.cacheKey(storeId), true);
      return cached;
    } catch (err) {
      logger.warn({ err, storeId }, '[FeatureService] Cache read failed, falling back to DB');
      return null;
    }
  }

  private async writeToCache(
    storeId: string,
    features: Record<FeatureKey, boolean>,
    ttlSeconds: number = CACHE_TTL
  ): Promise<void> {
    try {
      await redis.set(this.cacheKey(storeId), features, ttlSeconds);
    } catch (err) {
      logger.warn({ err, storeId }, '[FeatureService] Cache write failed');
    }
  }

  // ==========================================
  // DB Read — always returns full 21-key map
  // ==========================================

  /**
   * Build the full feature map for a store, resolving:
   *   1. Start with PLAN_BASELINE[plan] features enabled (defaults to false otherwise).
   *   2. Apply StoreFeature row overrides: enabled=true ADDS, enabled=false REMOVES.
   *
   * Pure transform; takes plan + rows so it can be reused with the
   * transaction client during write paths (defends against Neon
   * read-replica staleness — see updateStoreFeatures).
   *
   * Plan-change behavior: super-admin overrides PRESERVED across upgrade
   * AND downgrade. Plan changes never touch StoreFeature rows. See
   * docs/superpowers/plans/2026-05-27-feature-tiering-and-access-control.md.
   */
  private rowsToMap(
    plan: StorePlan,
    rows: Array<{ featureKey: string; enabled: boolean; expiresAt?: Date | null }>,
    flags?: {
      abandonedCartAutomation: boolean;
      whatsappAutomation: boolean;
      brandingRemoval: boolean;
      apiAccess: boolean;
      wholesalePricing: boolean;
      mcpAccess: boolean;
      featureTier: StorePlan;
    } | null,
    addonKeys: readonly string[] = []
  ): Record<FeatureKey, boolean> {
    // Start with all false.
    const map = Object.fromEntries(FEATURE_KEYS_ARRAY.map(key => [key, false])) as Record<
      FeatureKey,
      boolean
    >;
    // Layer 1: PLAN_BASELINE — what the plan includes by default. Keyed on the EFFECTIVE plan's tier from the
    // entitlements (a canceled subscription = free), not on `stores.plan`: that column is a directory mirror that a
    // canceled Growth store kept on `professional`, which left the whole Growth baseline on (#835, money-abuse S3).
    // `stores.plan` only decides when there is no plan decision at all (unknown store).
    const baseline = PLAN_BASELINE[flags?.featureTier ?? plan] ?? [];
    for (const key of baseline) {
      if (FEATURE_KEYS_ARRAY.includes(key as FeatureKey)) {
        map[key as FeatureKey] = true;
      }
    }
    // Layer 1.5: the plans engine's flags (SP5 automation + locked-pricing branding/API). They decide the
    // feature keys the engine names, both ways — a plan that turns the flag
    // on enables the feature, one that turns it off disables it — and sit
    // UNDER the per-store overrides so super-admin can still grant/revoke.
    if (flags) {
      map.abandoned_cart = flags.abandonedCartAutomation;
      // `whatsapp` (WhatsApp Business API integration) is deliberately NOT
      // derived from `flags.whatsappAutomation`: it is flagged OFF for every
      // plan (Ruling WHATSAPP-OFF-1, 2026-10-14) and only a StoreFeature
      // override (Layer 2) can turn it on. The plan limit itself stays in the
      // plans data for when the WhatsApp product launches.
      // Locked pricing (2026-10-05): branding removal -> Growth+Business;
      // merchant-admin MCP (keys, read tools, write tools) -> Growth + Business
      // (2026-10-14, decoupled from `apiAccess`; see planIncludesMerchantMcp).
      map.remove_branding = flags.brandingRemoval;
      // B2B wholesale pricing (Ruling B2B-1): Business + comped, decided by the plan limit.
      map['b2b.wholesale'] = flags.wholesalePricing;
      map.merchant_mcp = flags.mcpAccess;
      // The merchant's own write switch is `store.settings.mcpWriteEnabled`
      // (mcp/merchant-write.ts); a StoreFeature override still wins both ways.
      map.merchant_mcp_write = flags.mcpAccess;
    }
    // Layer 1.7: running paid add-ons (SELF-SERVICE A8): a purchase turns the feature ON. Staleness class BOUNDED:
    // a grant busts this cache (`addon_granted`) and the cache entry is written with a TTL cut at the soonest
    // running term end (`ttlFor`), so an expiry never rides on the 5-minute TTL (NEVER-stale, Ruling ADDON-SS-3).
    for (const key of addonKeys) map[key as FeatureKey] = true;
    // Layer 2: per-store overrides on top (a super-admin "off" still beats a purchase: goodwill/abuse override). An
    // override past its `expiresAt` is ignored: the feature falls back to the plan baseline (Ruling SF-EXPIRY-1;
    // resolved at read time, no sweep). The map is cached CACHE_TTL (5 min) and the public store payload 120 s on top,
    // so an expiry takes effect within that BOUNDED-stale window (nothing happens at the expiry instant to invalidate on).
    const nowMs = Date.now();
    for (const row of rows) {
      if (isOverrideExpired(row.expiresAt, nowMs)) continue;
      if (FEATURE_KEYS_ARRAY.includes(row.featureKey as FeatureKey)) {
        map[row.featureKey as FeatureKey] = row.enabled;
      }
    }
    return map;
  }

  private async readFromDb(
    storeId: string,
    withAddons = true
  ): Promise<Record<FeatureKey, boolean>> {
    return (await this.readResolved(storeId, withAddons)).map;
  }

  /**
   * The feature map plus the end of the soonest running paid add-on term (null when none feeds the map). The cache
   * entry must die no later than that instant: an entitlement is NEVER-stale (Ruling ADDON-SS-3), so a lapsed term
   * cannot ride on the TTL.
   */
  private async readResolved(
    storeId: string,
    withAddons = true
  ): Promise<{ map: Record<FeatureKey, boolean>; soonestAddonEnd: Date | null }> {
    // store_features is under FORCE ROW LEVEL SECURITY. This map is read from
    // BOTH request handlers (with tenant context) AND background fan-out
    // (order-created / abandoned-cart Inngest jobs) which have no tenant GUC —
    // and without it the per-store override rows return empty, so a feature
    // enabled/disabled by override would be mis-resolved (and the wrong value
    // Redis-cached). Everything is read inside one store-scope tx.
    const [store, rows, flags, addonKeys, soonestAddonEnd] = await withStore(storeId, async tx => {
      const [storeRow, featureRows, running] = await Promise.all([
        readStorePlan(tx, storeId),
        tx.storeFeature.findMany({
          where: { storeId },
          select: { featureKey: true, enabled: true, expiresAt: true },
        }),
        activeAddons(tx, storeId, new Date()),
      ]);
      const feeding = withAddons ? running.filter(r => ADDON_CATALOG[r.sku]?.featureKey) : [];
      const addonKeys = addonFeatureKeys(feeding);
      const soonest = feeding.length
        ? new Date(Math.min(...feeding.map(r => r.endsAt.getTime())))
        : null;
      // The plans engine's automation flags, read in the SAME store-scope tx (one
      // connection; a transient failure retries and fails closed together).
      const planFlags = storeRow
        ? await getAutomationFlags(storeId, tx, { legacyPlan: storeRow.plan })
        : null;
      return [storeRow, featureRows, planFlags, addonKeys, soonest] as const;
    });
    // If the store doesn't exist, return all-false (safe default; callers
    // already handle missing stores at the route level via requireStoreAccess).
    if (!store) {
      return {
        map: Object.fromEntries(FEATURE_KEYS_ARRAY.map(key => [key, false])) as Record<
          FeatureKey,
          boolean
        >,
        soonestAddonEnd: null,
      };
    }
    return {
      map: this.rowsToMap(store.plan as StorePlan, rows, flags, addonKeys),
      soonestAddonEnd,
    };
  }

  /**
   * What the store would have WITHOUT any paid add-on (plan baseline + super-admin overrides). Uncached, read by the
   * add-on renewal to see that the plan now includes the feature (the merchant must not keep paying for it).
   */
  async resolveWithoutAddons(storeId: string): Promise<Record<FeatureKey, boolean>> {
    return this.readFromDb(storeId, false);
  }

  /**
   * Invalidate the cached feature map for a store. Call AFTER any change
   * to `Store.plan` (which doesn't touch StoreFeature rows but does
   * change the resolved map). Best-effort — if Redis is down, the next
   * cache miss reads from DB anyway.
   */
  async invalidateCache(storeId: string): Promise<void> {
    try {
      forgetSweepMemo(this.prefetchKey(storeId));
      await redis.delete(this.cacheKey(storeId));
      // B2B: the public product payload lists the public price tiers only while `b2b.wholesale` is on, so any change to the
      // resolved feature map (plan change, plan-limit edit, override) must also drop the cached public product payloads.
      await invalidateStoreProductCaches(storeId);
      logger.debug({ storeId }, '[FeatureService] Cache invalidated');
    } catch (err) {
      logger.warn({ err, storeId }, '[FeatureService] Cache invalidation failed (non-fatal)');
    }
  }

  /**
   * Bust the PUBLIC-facing store cache (`public:store:*`) after any change
   * that affects the resolved feature map. `enabledFeatures` is embedded in
   * the `/public/stores/:slugOrId` and `/public/store/resolve` payloads,
   * which are cached independently (120s TTL) of this service's own
   * `features:store:*` cache — `invalidateCache` above only busts the
   * latter. Without this, a super-admin feature toggle meant to be a <=300s
   * rollback lever could take up to that OTHER cache's TTL to reach
   * llms.txt / the storefront (audit-followup #1668). Best-effort, mirrors
   * `bustStoreCaches`'s own error handling: a Redis outage here must not
   * fail the admin write that already committed.
   */
  async bustPublicStoreCache(storeId: string): Promise<void> {
    try {
      // `stores` is under RLS (R-EBDA-005): read in the store's own scope.
      const store = await withStore(storeId, tx =>
        tx.store.findUnique({
          where: { id: storeId },
          select: { slug: true, domain: true },
        })
      );
      if (!store) return;
      await bustStoreCaches(storeId, store.slug, store.domain);
    } catch (err) {
      logger.warn({ err, storeId }, '[FeatureService] Public cache bust failed (non-fatal)');
    }
  }

  // ==========================================
  // Public API
  // ==========================================

  /**
   * Returns a full map of all 21 feature keys → boolean for the given store.
   * Checks Redis cache first; on miss reads from DB and populates cache.
   */
  async getStoreFeatures(storeId: string): Promise<Record<FeatureKey, boolean>> {
    // Always live (NEVER-stale entitlements): a paid side effect re-checks through here just before it acts. The prefetched
    // sweep maps are read ONLY by `selectEnabled`, to decide which stores to scan.
    return this.resolveStoreFeatures(storeId);
  }

  private prefetchKey = (storeId: string): string => `features-prefetch:${storeId}`;

  /**
   * Which of `storeIds` have `featureKey` on, for SELECTING the stores a sweep visits (never as the gate of a paid side effect).
   * One batched prefetch for the run (`prefetchStoreFeatures`), then a lookup; a store the prefetch could not resolve is checked
   * live. Entitlements are NEVER-stale, so every paid action (send, charge, AI call, external post) must still call
   * `isFeatureEnabled` live just before it acts: a downgrade or override revoke landing mid-run is seen there.
   */
  async selectEnabled(storeIds: readonly string[], featureKey: FeatureKey): Promise<string[]> {
    await this.prefetchStoreFeatures(storeIds);
    const scope = currentSweepScope();
    const out: string[] = [];
    for (let i = 0; i < storeIds.length; i += 20) {
      const part = storeIds.slice(i, i + 20);
      const flags = await Promise.all(
        part.map(async id => {
          const hit = scope?.memo.get(this.prefetchKey(id));
          if (hit) return ((await hit.p) as Record<FeatureKey, boolean>)[featureKey] ?? false;
          return this.isFeatureEnabled(id, featureKey).catch(() => false);
        })
      );
      part.forEach((id, j) => {
        if (flags[j]) out.push(id);
      });
    }
    return out;
  }

  /**
   * STALENESS: the prefetch and the maps it seeds live ONLY in the current sweep scope (one cron job run / one queue message)
   * and are read ONLY by `selectEnabled`; nothing is written to Redis, KV or module state, so there is no cross-request or
   * cross-run cache. `getStoreFeatures` / `isFeatureEnabled` stay live (entitlements are NEVER-stale).
   *
   * One batched read for many stores (instead of `store_features` + `store_subscriptions` + `plans` per store): only inside a
   * sweep scope on a Worker WITHOUT Postgres (there the platform D1 is the only source `getEntitlements` reads; with Postgres
   * bound it reads the Postgres row first, so the batch would not be equivalent and is skipped). A store this cannot resolve
   * exactly (gone, not on its DO) is left out alone and resolves per store as before; the rest of its chunk stays batched.
   */
  async prefetchStoreFeatures(storeIds: readonly string[]): Promise<void> {
    const scope = currentSweepScope();
    if (!scope || !postgresRemovedOnThisWorker()) return;
    const platform = await platformDb();
    if (!platform) return;
    const CHUNK = 50; // D1: 100 bound parameters per statement
    const ids = [...new Set(storeIds)].filter(id => !scope.memo.has(this.prefetchKey(id)));
    for (let i = 0; i < ids.length; i += CHUNK) {
      const part = ids.slice(i, i + CHUNK);
      try {
        const legacy = new Map<string, StorePlan>();
        await Promise.all(
          part.map(async id => {
            try {
              const repo = await storeRepo(id);
              if (repo.backend !== 'do') return;
              const row = await (repo.db as unknown as Prisma.TransactionClient).store.findUnique({
                where: { id },
                select: { plan: true },
              });
              if (row) legacy.set(id, row.plan as StorePlan);
            } catch {
              // gone / unreadable store: left out alone, it resolves per store (and 404s there as before)
            }
          })
        );
        const known = part.filter(id => legacy.has(id));
        if (known.length === 0) continue;
        // running add-ons are entitlements too: read for the whole chunk in one statement, never per store
        const addonsBy = await activeAddonTermsForStores(
          platform as unknown as Prisma.TransactionClient,
          known,
          new Date()
        );
        const [featureRows, subs] = await Promise.all([
          platform.storeFeature.findMany({
            where: { storeId: { in: known } },
            select: { storeId: true, featureKey: true, enabled: true, expiresAt: true },
          }),
          platform.storeSubscription.findMany({
            where: { storeId: { in: known } },
            select: {
              storeId: true,
              planCode: true,
              status: true,
              billingMethod: true,
              nextRetryAt: true,
            },
          }),
        ]);
        type SubRow = {
          planCode: string;
          status: string;
          billingMethod: string | null;
          nextRetryAt: Date | null;
        };
        const subBy = new Map<string, SubRow>(
          (subs as Array<SubRow & { storeId: string }>).map(r => [r.storeId, r])
        );
        const codes = [
          ...new Set(
            known.map(id => {
              const sub = subBy.get(id);
              const r = automationFlagsFromRows(legacy.get(id)!, sub, new Map());
              return r.effectiveCode;
            })
          ),
        ];
        const planList = (await platform.plan.findMany({
          where: { code: { in: codes } },
        })) as Array<{ code: string; limits: unknown; featureTier?: string }>;
        const planRows = new Map(planList.map(p => [p.code, p]));
        const featBy = new Map<
          string,
          Array<{ featureKey: string; enabled: boolean; expiresAt: Date | null }>
        >();
        for (const r of featureRows as Array<{
          storeId: string;
          featureKey: string;
          enabled: boolean;
          expiresAt: Date | null;
        }>) {
          const list = featBy.get(r.storeId) ?? [];
          list.push(r);
          featBy.set(r.storeId, list);
        }
        for (const id of known) {
          const { flags } = automationFlagsFromRows(legacy.get(id)!, subBy.get(id), planRows);
          seedSweepMemo(
            this.prefetchKey(id),
            this.rowsToMap(
              legacy.get(id)!,
              featBy.get(id) ?? [],
              flags,
              addonFeatureKeys(
                (addonsBy.get(id) ?? []).filter(r => ADDON_CATALOG[r.sku]?.featureKey)
              )
            )
          );
        }
      } catch (err) {
        // Not fatal: the stores of this chunk resolve one by one, exactly as before.
        logger.warn(
          { err },
          '[FeatureService] batched feature prefetch failed; resolving per store'
        );
      }
    }
  }

  private async resolveStoreFeatures(storeId: string): Promise<Record<FeatureKey, boolean>> {
    // 1. Try cache
    const cached = await this.readFromCache(storeId);
    if (cached !== null) {
      return cached;
    }

    // 2. Cache miss — single-flight the DB read + cache populate so
    // concurrent callers for the SAME store share one `readFromDb()` call
    // (2 queries) instead of each running their own. A late waiter that
    // arrives after the fetch resolved re-reads the now-warm cache on its
    // next call.
    // (SharedFlight: a disconnecting first caller cannot leave a dead read behind, CANCELLED-LEADER-1)
    return this.inFlight.run(storeId, async () => {
      logger.debug({ storeId }, '[FeatureService] Cache miss, reading from DB');
      const inOutage = Date.now() - this.connectionOutageAt < RETRY_SUSPEND_AFTER_OUTAGE_MS;
      let features: Record<FeatureKey, boolean>;
      let soonestAddonEnd: Date | null = null;
      try {
        const resolved = await retryOnWriteConflict(() => this.readResolved(storeId), {
          ...DB_READ_RETRY,
          retries: inOutage ? 0 : DB_READ_RETRY.retries,
          label: 'feature.readFromDb',
        });
        features = resolved.map;
        soonestAddonEnd = resolved.soonestAddonEnd;
      } catch (err) {
        // Still fails CLOSED (RULINGS SN-4) — this only stops the next reads
        // from paying for a retry while the outage lasts.
        if (isConnectionFailure(err)) this.connectionOutageAt = Date.now();
        throw err;
      }
      this.connectionOutageAt = 0;

      // 3. Populate cache (best-effort)
      // (the entry dies at the soonest paid term end, never later: addon expiry is NEVER-stale)
      await this.writeToCache(storeId, features, ttlFor(soonestAddonEnd, Date.now()));

      return features;
    });
  }

  /**
   * Returns whether a single feature is enabled for the given store.
   */
  async isFeatureEnabled(storeId: string, featureKey: FeatureKey): Promise<boolean> {
    const features = await this.getStoreFeatures(storeId);
    return features[featureKey] ?? false;
  }

  /**
   * Returns only the keys of features that are currently enabled.
   * Intended for the public store endpoint.
   */
  async getEnabledFeatureKeys(storeId: string): Promise<string[]> {
    const features = await this.getStoreFeatures(storeId);
    return (Object.keys(features) as FeatureKey[]).filter(key => features[key]);
  }

  /**
   * Upserts multiple feature flags in a single transaction.
   * - Sets enabledAt = now() when enabling, null when disabling.
   * - Sets enabledBy = userId.
   * - After writing, re-reads ALL features from DB and SETs the Redis cache
   *   (avoids Neon replica staleness by not deleting then reading stale data).
   * Returns the full feature map.
   */
  async updateStoreFeatures(
    storeId: string,
    updates: Partial<Record<FeatureKey, boolean>>,
    userId: string,
    /**
     * Expiry + reason for the overrides written by this call (Ruling SF-EXPIRY-1). PATCH semantics per field: a key that is present is SET
     * (`null` clears it), a key that is absent leaves an existing row's value alone; a new row gets none.
     */
    meta?: { expiresAt?: Date | null; reason?: string | null }
  ): Promise<Record<FeatureKey, boolean>> {
    // The one door every switch goes through: a locked feature (LOCKED_FEATURES) can be switched off, never on
    for (const [key, enabled] of Object.entries(updates)) {
      const why = LOCKED_FEATURES[key as FeatureKey];
      if (enabled && why) throw new AppError(409, 'FEATURE_LOCKED', why, { feature: key });
    }
    const now = new Date();

    // Run upserts AND the post-write read in a single interactive
    // transaction. Reading via the same `tx` client guarantees the
    // SELECT goes to the primary that just absorbed the writes —
    // avoids the Neon read-replica staleness window where the cache
    // would otherwise be repopulated with the pre-write row state.
    // ONE store-scope section (a real transaction on Postgres; on the Worker the lazy scope routes `storeFeature` to the platform
    // D1). NOT `withMoneyTx(prisma, ...)`: that opens a Postgres interactive transaction, which no longer exists on the Worker
    // (POSTGRES_REMOVED: every toggle of a feature, incl. the customer-intelligence hints switch, answered 500).
    // On the platform D1 a multi-key update is NOT one transaction: if it throws after some keys were written the cached map no
    // longer matches the rows, so the cache key is dropped on failure (the next read rebuilds it from the rows).
    let fresh: { map: Record<FeatureKey, boolean>; soonest: Date | null };
    try {
      fresh = await withStore(storeId, async (tx: Prisma.TransactionClient) => {
        for (const [featureKey, enabled] of Object.entries(updates)) {
          // A caller that did not send `expiresAt` must not inherit a PAST one: the row would stay ignored by
          // rowsToMap (200 + toast, nothing changes). Clear it, so the toggle makes a fresh non-expiring override.
          if (meta?.expiresAt === undefined) {
            await tx.storeFeature.updateMany({
              where: { storeId, featureKey, expiresAt: { lte: now } },
              data: { expiresAt: null },
            });
          }
          await tx.storeFeature.upsert({
            where: { storeId_featureKey: { storeId, featureKey } },
            create: {
              storeId,
              featureKey,
              enabled: enabled as boolean,
              enabledAt: enabled ? now : null,
              enabledBy: userId,
              expiresAt: meta?.expiresAt ?? null,
              reason: meta?.reason ?? null,
            },
            update: {
              enabled: enabled as boolean,
              enabledAt: enabled ? now : null,
              enabledBy: userId,
              ...(meta?.expiresAt !== undefined ? { expiresAt: meta.expiresAt } : {}),
              ...(meta?.reason !== undefined ? { reason: meta.reason } : {}),
            },
          });
        }
        // Read plan + override rows through the SAME tx so the resolved map reflects the writes just made. The plan comes from
        // the store's own backend (a Durable Object store's record is its DO), as in `readFromDb`.
        const store = await readStorePlan(tx, storeId);
        const rows = await tx.storeFeature.findMany({
          where: { storeId },
          select: { featureKey: true, enabled: true, expiresAt: true },
        });
        const flags = await getAutomationFlags(storeId, tx, { legacyPlan: store?.plan ?? 'free' });
        // the store's running add-ons count as entitlements; the soonest term end bounds the cache TTL (never-stale class)
        const running = (await activeAddons(tx, storeId, new Date())).filter(
          r => ADDON_CATALOG[r.sku]?.featureKey
        );
        const addonKeys = addonFeatureKeys(running);
        const soonest = running.length
          ? new Date(Math.min(...running.map(r => r.endsAt.getTime())))
          : null;
        return {
          map: this.rowsToMap((store?.plan ?? 'free') as StorePlan, rows, flags, addonKeys),
          soonest,
        };
      });
    } catch (err) {
      await this.invalidateCache(storeId);
      // the public storefront payload embeds `enabledFeatures`: drop it too, or it shows the old flags until its TTL
      await this.bustPublicStoreCache(storeId);
      throw err;
    }

    await this.writeToCache(storeId, fresh.map, ttlFor(fresh.soonest, Date.now()));
    const freshFeatures = fresh.map;
    await this.bustPublicStoreCache(storeId);

    logger.info(
      { storeId, updatedKeys: Object.keys(updates) },
      '[FeatureService] Features updated'
    );

    return freshFeatures;
  }

  /**
   * Enables or disables a single feature flag. Idempotent.
   */
  async setFeature(
    storeId: string,
    featureKey: FeatureKey,
    enabled: boolean,
    userId: string,
    meta?: { expiresAt?: Date | null; reason?: string | null }
  ): Promise<Record<FeatureKey, boolean>> {
    return this.updateStoreFeatures(storeId, { [featureKey]: enabled }, userId, meta);
  }

  /**
   * Removes a StoreFeature override row, so the feature falls back to
   * the PLAN_BASELINE value. Used by the super-admin "Reset to plan
   * defaults" button + the per-row "Clear override" action.
   */
  async clearFeatureOverride(
    storeId: string,
    featureKey: FeatureKey
  ): Promise<Record<FeatureKey, boolean>> {
    // Super-admin route, no ambient store scope: bind the target store (the caller already
    // passed requireStoreAccess) so the tenant guard and RLS see it.
    await withStore(storeId, tx =>
      tx.storeFeature
        .delete({ where: { storeId_featureKey: { storeId, featureKey } } })
        .catch(() => {
          // Row didn't exist — already at baseline. No-op.
        })
    );
    await this.invalidateCache(storeId);
    await this.bustPublicStoreCache(storeId);
    return this.getStoreFeatures(storeId);
  }

  /**
   * Deletes ALL StoreFeature override rows for the store, resetting
   * every feature to its plan baseline. Super-admin nuclear button.
   */
  async resetAllOverrides(storeId: string): Promise<Record<FeatureKey, boolean>> {
    await withStore(storeId, tx => tx.storeFeature.deleteMany({ where: { storeId } }));
    await this.invalidateCache(storeId);
    await this.bustPublicStoreCache(storeId);
    logger.info({ storeId }, '[FeatureService] All overrides cleared (reset to plan baseline)');
    return this.getStoreFeatures(storeId);
  }

  /**
   * Changes the store's plan. Per the 2026-05-27 architectural decision,
   * this does NOT touch StoreFeature rows — every existing override is
   * preserved across upgrade and downgrade. Returns the freshly resolved
   * feature map.
   */
  async setStorePlan(
    storeId: string,
    plan: StorePlan,
    userId: string
  ): Promise<Record<FeatureKey, boolean>> {
    await withStore(storeId, tx =>
      storeUpdate(tx, {
        where: { id: storeId },
        data: { plan, updatedAt: new Date() },
      })
    );
    // Keep the subscription (limits) on the plan the enum now names (SP5).
    await withStore(storeId, tx => syncSubscriptionFromLegacyPlan(tx, storeId, plan));
    await this.invalidateCache(storeId);
    await this.bustPublicStoreCache(storeId);
    logger.info(
      { storeId, plan, userId },
      '[FeatureService] Store plan changed (overrides preserved)'
    );
    return this.getStoreFeatures(storeId);
  }
}

// Singleton instance — matches pattern of other services
export const featureService = new FeatureService();
