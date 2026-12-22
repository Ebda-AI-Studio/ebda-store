/**
 * Row 4021, option 1: how often shoppers search for something already searched, read from the search log each store already
 * keeps (`search_query_daily`, 90 days). Numbers only: no term and no store id leaves this function, and nothing is stored.
 * "Repeated" is every search after the first of its term in one store. It counts all logged searches, not only those by
 * meaning, and one shopper counts a term once in 30 minutes (the log's own rule).
 */
import { storeDirectory, withoutHiddenStores } from '@ebda/database';
import { analyticsMoney } from '../lib/analytics-backend';
import logger from '../lib/logger';

export interface SearchRepeatStats {
  stores: number;
  failedStores: number;
  searches: number;
  repeated: number;
}

/** Never throws: it rides the daily purge run, which must not fail over a statistic. */
export async function countRepeatedSearches(): Promise<SearchRepeatStats> {
  const out: SearchRepeatStats = { stores: 0, failedStores: 0, searches: 0, repeated: 0 };
  try {
    const stores = await withoutHiddenStores(() => storeDirectory());
    // one store at a time: one small read each, once a day
    for (const { id } of stores) {
      try {
        const money = await analyticsMoney(id, 'read');
        if (!money) continue;
        const r = await money.searchInsights({
          sinceMs: 0,
          minShown: 1,
          zeroOnly: false,
          limit: 1,
        });
        out.stores += 1;
        out.searches += r.totals.searches;
        out.repeated += r.totals.searches - r.distinctTerms;
      } catch {
        out.failedStores += 1;
      }
    }
  } catch (err) {
    out.failedStores += 1;
    logger.warn({ err }, 'search-repeat-count: the store list could not be read');
  }
  return out;
}
