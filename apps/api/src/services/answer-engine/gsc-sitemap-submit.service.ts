/**
 * Submits a store's sitemap to Google Search Console (`sitemaps.submit`).
 *
 * Creating/verifying a property (gsc-domain-verification.service.ts) does not tell Google the
 * site exists: a new custom domain with no backlinks can show zero impressions forever. This
 * module PUTs `https://<host>/sitemap.xml` under the property that covers the store:
 *   - custom domain: its own property (`sc-domain:<host>` or `https://<host>/`);
 *   - `<slug>.myebda.com` / `<slug>.ebda.app`: the platform's parent `sc-domain:` property
 *     (the sitemap URL is the store's own, so it sits under that property).
 *
 * Idempotent: one submit per store, host and week (a counter keyed `<storeId>:<host>`, so a host
 * change submits again). FAIL-SOFT (Constitution M13): a failed submit is logged, gives the week
 * back so the next run retries, and never throws to the ingest.
 */
import type { Options } from 'express-rate-limit';
import { storeHost } from '@ebda/shared';
import logger from '../../lib/logger';
import { fetchWithTimeout } from '../../lib/fetch-timeout';
import { makeRateLimitStore, rateLimitRedisClient } from '../../middleware/security';
import { mintGscWriteToken, resolveGscTarget, type GscTarget } from './gsc-client';

const SITES_API_BASE = 'https://www.googleapis.com/webmasters/v3/sites';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

type GscSitemapStatus = 'submitted' | 'recent' | 'no_host' | 'no_access' | 'failed';

export interface GscSitemapDeps {
  /** The store's public host (custom domain without `www.`, else its platform host), or null. */
  readHost: (storeId: string) => Promise<string | null>;
  resolveTarget: (host: string) => Promise<GscTarget | null>;
  submit: (siteUrl: string, feedpath: string) => Promise<boolean>;
  /** true = this store+host has not been submitted this week (and now holds the week). */
  takeWeek: (key: string) => Promise<boolean>;
  giveWeekBack: (key: string) => Promise<void>;
}

let weekStore: ReturnType<typeof makeRateLimitStore> | undefined;
function weeks() {
  if (!weekStore) {
    weekStore = makeRateLimitStore(rateLimitRedisClient, 'gsc-sitemap-week');
    weekStore.init?.({ windowMs: WEEK_MS, limit: 1 } as Options);
  }
  return weekStore;
}

export const realGscSitemapDeps: Omit<GscSitemapDeps, 'readHost'> = {
  resolveTarget: host => resolveGscTarget(host),
  async submit(siteUrl, feedpath) {
    const url = `${SITES_API_BASE}/${encodeURIComponent(siteUrl)}/sitemaps/${encodeURIComponent(feedpath)}`;
    const res = await fetchWithTimeout(url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${await mintGscWriteToken()}` },
    });
    if (!res.ok) logger.warn({ status: res.status }, 'gsc-sitemap: sitemaps.submit rejected');
    return res.ok;
  },
  // A counter failure lets the submit run: submitting twice is harmless.
  async takeWeek(key) {
    try {
      return (await weeks().increment(key)).totalHits <= 1;
    } catch (err) {
      logger.warn({ err }, 'gsc-sitemap: could not count the week');
      return true;
    }
  },
  async giveWeekBack(key) {
    try {
      await weeks().resetKey(key);
    } catch (err) {
      logger.warn({ err }, 'gsc-sitemap: could not give the week back');
    }
  },
};

/** The public host of a store row: its custom domain, else the platform host of its slug. */
export function sitemapHost(store: { domain: string | null; slug: string | null } | null) {
  const custom = store?.domain
    ?.trim()
    .toLowerCase()
    .replace(/^www\./, '');
  if (custom) return custom;
  return store?.slug ? storeHost(store.slug) : null;
}

export async function submitStoreSitemap(
  storeId: string,
  deps: GscSitemapDeps
): Promise<GscSitemapStatus> {
  let key: string | null = null;
  try {
    const host = await deps.readHost(storeId);
    if (!host) return 'no_host';
    const target = await deps.resolveTarget(host);
    if (!target) return 'no_access';

    key = `${storeId}:${host}`;
    if (!(await deps.takeWeek(key))) return 'recent';

    const ok = await deps.submit(target.siteUrl, `https://${host}/sitemap.xml`);
    if (!ok) {
      await deps.giveWeekBack(key);
      return 'failed';
    }
    logger.info({ storeId, siteUrl: target.siteUrl }, 'gsc-sitemap: sitemap submitted');
    return 'submitted';
  } catch (err) {
    logger.warn(
      { storeId, err: err instanceof Error ? err.message : String(err) },
      'gsc-sitemap: submit failed, continuing'
    );
    if (key) await deps.giveWeekBack(key).catch(() => undefined);
    return 'failed';
  }
}
