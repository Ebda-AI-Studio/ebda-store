/** Row 3417: the numbers the help article prints for the trial and the pause come from trial-end.ts, not from a second copy. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TRIAL_LENGTH_DAYS, UNPAID_PAUSE_DAYS } from '@ebda/shared';

const article = (l: 'en' | 'ar') =>
  readFileSync(
    new URL(`../../apps/help/content/${l}/create-your-store.mdx`, import.meta.url),
    'utf8'
  );

describe('create-your-store help article numbers', () => {
  it('en: the trial length, the due day and the pause days match trial-end.ts', () => {
    const en = article('en');
    expect(en).toContain(`The ${TRIAL_LENGTH_DAYS}-day trial`);
    expect(en).toContain(`On day ${TRIAL_LENGTH_DAYS + 1} the payment`);
    expect(en).toContain(`within ${UNPAID_PAUSE_DAYS} days`);
  });
  it('ar: the same numbers appear', () => {
    const ar = article('ar');
    expect(ar).toContain(String(TRIAL_LENGTH_DAYS));
    expect(ar).toContain(String(TRIAL_LENGTH_DAYS + 1));
    expect(ar).toContain(String(UNPAID_PAUSE_DAYS));
  });
});
