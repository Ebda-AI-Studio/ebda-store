# Gold: warn the merchant BEFORE a manual rate blocks selling (register row 751, item 2)

Status lives in the register; this plan is open until the row is LIVE-VERIFIED.

## Four lines

- Must work: a store on a manual gold rate (gold pricing on, automatic rate off) sees «manual rate expires in X h» in the admin from 4 h before the 26 h limit, with a one-tap "turn on the automatic rate" and a link to enter today's rates; the warning e-mail goes out to such a store whether or not it has a gold piece yet.
- Flows exercised: GET /gold-rates `expiry` at 21 h 59 / 22 h / 25 h 59 / 26 h; the settings write behind the one-tap; the staleness watch for a store with no product, a store with one, no owner address, a closed store; the checkout refusal at 26 h; the dashboard banner and the gold-rates page, ar + en, 390 and 1280.
- Must NOT change: the block itself (age >= max age, `GOLD_RATE_STALE`, fail closed); the "selling paused" e-mail and store P1 (still only for a store that sells gold); the feed-on stores' behaviour; no new table, no migration.
- Done: the tests below, each shown red when its fix is reverted (PR "Mutation check"); contact sheet held for Ahmad.

## Design

1. One constant: `GOLD_WARN_BEFORE_MINUTES = 240` in `@ebda/shared` (gold-pricing schema). The watch handler, the D1/DO selection (`lib/jobs/gold-stores.ts`) and the API read it. The Postgres definer `ebda_gold_rate_watch` keeps its own 240 (a retired backend, see Not verified).
2. Server computes, the admin renders: `services/gold-rate/expiry.ts` (pure) returns `{ manual, expiresInMinutes, warn, warnBeforeMinutes }`; `GoldRateService.getState` adds it as `expiry`. `warn` = manual and 0 < minutes left <= 240. From the block on, the existing "out of date" banner takes over.
3. Admin: `GoldExpiryWarning` (dashboard `GoldRateBanner` + gold-rates page). Button `lg` (48 px, one-handed merchant flow), link as an outline `lg` button; foundation tokens only (`warning`, `border`, `primary`). One-tap = the existing `PUT /gold-rates/settings` with the full body and only `feedEnabled` flipped; a 403 (staff) says only the owner can.
4. E-mail: `watchForDoStore` also returns the rows of a manual-rate, feed-off store with no gold piece, tagged `sells: false`. The handler warns on every row, but "selling paused" + P1 only on `sells` rows. A warning with no valid owner address is not queued and not marked sent. Dedupe: the existing `gold:stale-warn:<store>:<rateId>` sentinel (one per rate = one per expiry window).
5. Not built (and why): push / WhatsApp (separate channels, no template); an immediate feed fetch when the one-tap switches the automatic rate on (the feed cron is every 6 h, so the next update can land after a deadline that is closer than 6 h; the copy says so and offers the rates link).

## Tests (workerd + D1)

`apps/api/workers-do/gold-warn-before-block.test.ts`: real StoreDO + D1 directory + real service / selection / handler; faked edges only: identity service (owner e-mail), e-mail transport, alert sink, sentinel store. `tests/unit/gold-rate-banner.test.tsx`: banner rendering, the one-tap body, the 403 line.
