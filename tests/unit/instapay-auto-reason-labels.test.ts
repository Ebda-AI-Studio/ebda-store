import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REASON_ORDER } from '../../packages/shared/src/foundation/instapay-decision';

// Every reason code a decision row can carry has an Arabic and an English label in the admin queue (billingEvents.autoConfirm.reasons): the
// foundation's decision reasons, plus AUTO_RUN_INTERRUPTED, which the stuck sweep (instapay-auto-confirm.service.ts) gives a run that crashed
// before it decided. A code with no label would show a bare identifier to a person.
const messages = (lang: 'en' | 'ar') =>
  JSON.parse(
    readFileSync(join(__dirname, `../../apps/admin/src/i18n/messages/${lang}.json`), 'utf8')
  ) as { billingEvents: { autoConfirm: { reasons: Record<string, string> } } };

describe('every stored decision reason has an English and an Arabic label', () => {
  for (const lang of ['en', 'ar'] as const) {
    it(`${lang}: all codes are labelled`, () => {
      const labels = messages(lang).billingEvents.autoConfirm.reasons;
      for (const code of [...REASON_ORDER, 'AUTO_RUN_INTERRUPTED'])
        expect(labels[code]?.trim(), `${lang} label for ${code}`).toBeTruthy();
    });
  }
  it('the sweep reason is the one the service stores', () => {
    const src = readFileSync(
      join(__dirname, '../../apps/api/src/services/billing/instapay-auto-confirm.service.ts'),
      'utf8'
    );
    expect(src).toContain("const INTERRUPTED: StoredReason = 'AUTO_RUN_INTERRUPTED'");
  });
});
