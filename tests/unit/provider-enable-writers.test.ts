/**
 * Which files may write the "on" switch of a payment gateway or a shipping carrier. A provider an admin turned off stays off at the
 * OFF -> ON write itself (`enableWithBlockCheck`), so a new writer of `isEnabled` / `enabled` must be added here on purpose, with its
 * reason: the guarded ones route through the block check, the manual ones (COD, InstaPay, manual delivery) have nothing to block.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '../../apps/api/src');

/** file -> why it may write the on switch */
const ALLOWED: Record<string, string> = {
  'routes/payment-settings.routes.ts':
    'create (assertProviderMayTurnOn), toggle (enableWithBlockCheck), credentials (only ever switches OFF)',
  'services/store-payment-config.service.ts':
    'the settings PUT writer (enableWithBlockCheck) + forcePaymentOff',
  'services/provider-activation.service.ts':
    'the confirm step (enableWithBlockCheck) + forceProviderOff',
  'services/shipping-carrier.service.ts':
    'upsertCarrierConfig (enableWithBlockCheck) + forceCarrierOff + default flag',
  'services/onboarding.service.ts': 'manual: COD only',
  'services/onboarding-instapay.ts': 'manual: InstaPay only',
  'services/provisioning.service.ts': 'manual: the COD row of a new store',
};

const WRITE =
  /(paymentConfig|shippingCarrierConfig)\s*\.\s*(create|createMany|update|updateMany|upsert)\s*\(/;
const SWITCH = /\b(isEnabled|enabled)\s*:/;

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) yield p;
  }
}

describe('writers of the provider on switch', () => {
  it('only the listed files write isEnabled / enabled of a payment or carrier config row', () => {
    const found: string[] = [];
    for (const f of walk(SRC)) {
      const src = readFileSync(f, 'utf8');
      // a write call whose data (the next 600 chars) names the on switch
      let at = 0;
      for (;;) {
        const m = WRITE.exec(src.slice(at));
        if (!m) break;
        const start = at + m.index;
        if (SWITCH.test(src.slice(start, start + 600))) {
          found.push(relative(SRC, f));
          break;
        }
        at = start + m[0].length;
      }
    }
    expect(
      found.filter(f => !(f in ALLOWED)),
      'a new writer of the provider on switch: route it through enableWithBlockCheck (or justify it as manual) and list it here'
    ).toEqual([]);
  });

  it('every guarded writer file calls the block check', () => {
    const guarded = [
      'routes/payment-settings.routes.ts',
      'services/store-payment-config.service.ts',
      'services/provider-activation.service.ts',
      'services/shipping-carrier.service.ts',
    ];
    for (const f of guarded) {
      expect(readFileSync(join(SRC, f), 'utf8'), f).toMatch(
        /enableWithBlockCheck|assertProviderMayTurnOn/
      );
    }
  });
});
