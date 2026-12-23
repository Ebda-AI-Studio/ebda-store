/**
 * Retro 2026-12-22 item 2: the gold-rate FEED (fetching and watching a rate source) is not money; the gold rate that prices a product is.
 * ONE list (scripts/ci/deploy-change-paths.json): `money` says what is money, `notMoney` carves the feed out of it. This test pins both
 * sides, so neither the carve-out nor the money list can drift alone.
 */
import { describe, expect, it } from 'vitest';
import { check, LABEL } from '../../scripts/ci/deploy-change-label.mjs';

const FEED = [
  'apps/api/src/lib/inngest/functions/gold-rate-staleness-watch.ts',
  'apps/api/src/services/gold-rate/feed/gold-api.ts',
  'apps/api/src/services/gold-rate/feed/er-api.ts',
  'apps/api/src/services/gold-rate/feed/currency-api.ts',
  'apps/api/src/services/gold-rate/feed/failure.ts',
  'apps/api/src/services/gold-rate/feed/probe.ts',
];
const STILL_MONEY = [
  // applies the rate: calls GoldRateService.applyRates, which reprices
  'apps/api/src/lib/inngest/functions/gold-rate-feed-fetch.ts',
  // calculates the price per gram that is applied (conversion, store premium)
  'apps/api/src/services/gold-rate/feed/adapter.ts',
  'apps/api/src/services/gold-rate/gold-rate.service.ts',
  'apps/api/src/services/gold-rate/automatic.ts',
  'apps/api/src/services/gold-rate/gate.ts',
  'apps/api/src/services/billing/plans.ts',
  'packages/shared/src/money.ts',
];

describe('the gold-rate feed is not a money change', () => {
  for (const file of FEED) {
    it(`${file} needs no label, in any status`, () => {
      for (const status of ['A', 'M', 'D'])
        expect(check([{ file, status }], []).ok, `${status} ${file}`).toBe(true);
    });
  }
  for (const file of STILL_MONEY) {
    it(`${file} still needs the label`, () => {
      for (const status of ['A', 'M', 'D']) {
        expect(check([{ file, status }], []).ok, `${status} ${file}`).toBe(false);
        expect(check([{ file, status }], [LABEL]).ok).toBe(true);
      }
    });
  }
  it('a feed file next to a money file still needs the label (only the feed is carved out)', () => {
    const files = [
      { file: FEED[0], status: 'M' },
      { file: STILL_MONEY[0], status: 'M' },
    ];
    expect(check(files, []).ok).toBe(false);
  });
});
