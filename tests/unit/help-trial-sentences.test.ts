/** Row 3417: each trial number is pinned inside its own sentence; a bare "3" anywhere in the article proves nothing. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TRIAL_LENGTH_DAYS, UNPAID_PAUSE_DAYS } from '@ebda/shared';

const article = (l: 'en' | 'ar') =>
  readFileSync(
    new URL(`../../apps/help/content/${l}/create-your-store.mdx`, import.meta.url),
    'utf8'
  );

describe('create-your-store trial sentences', () => {
  it('en', () => {
    const en = article('en');
    expect(en).toContain(`The ${TRIAL_LENGTH_DAYS}-day trial`);
    expect(en).toContain(`On day ${TRIAL_LENGTH_DAYS + 1} the payment`);
    expect(en).toContain(`within ${UNPAID_PAUSE_DAYS} days`);
  });
  it('ar', () => {
    const ar = article('ar');
    expect(ar).toContain(`فترة التجربة ${TRIAL_LENGTH_DAYS} يوم`);
    expect(ar).toContain(`في يوم ${TRIAL_LENGTH_DAYS + 1} `);
    expect(ar).toContain(`خلال ${UNPAID_PAUSE_DAYS} أيام`);
  });
});
