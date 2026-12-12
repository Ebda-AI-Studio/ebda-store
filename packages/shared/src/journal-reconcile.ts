/**
 * The journal repair's two time limits, for the operator figures (packages/repo/src/do/do-metrics.ts, Ruling DO-METRICS-1). They equal the
 * defaults of the hourly repair (order-created-stuck-sweep.ts); tests/unit/do-metrics-hub.test.ts fails when one side changes alone.
 * A pure constants module: no imports, safe inside a Durable Object bundle.
 */
export const JOURNAL_REPAIR_MAX_AGE_HOURS_DEFAULT = 72;
/** A paid order younger than this is skipped: its post-payment fan-out may still be running. */
export const JOURNAL_REPAIR_GRACE_MINUTES_DEFAULT = 10;
