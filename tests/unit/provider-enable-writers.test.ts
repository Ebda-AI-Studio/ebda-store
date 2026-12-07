/**
 * Which files may write the "on" switch of a payment gateway or a shipping carrier. A provider an admin turned off stays off at the
 * OFF -> ON write itself (`enableWithBlockCheck`), so a new writer of `isEnabled` / `enabled` must be added here on purpose, with its
 * reason: the guarded ones route through the block check, the manual ones (COD, InstaPay, manual delivery) have nothing to block.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '../../apps/api/src');

/** file -> function -> number of write calls that name the on switch, with the reason the function may write it */
const ALLOWED: Record<string, Record<string, { count: number; why: string }>> = {
  'routes/payment-settings.routes.ts': {
    loadOwnedStore: {
      count: 2,
      why: 'create (assertProviderMayTurnOn) and the credentials save (only ever switches OFF)',
    },
    encryptCredentials: {
      count: 2,
      why: 'the credentials and settings saves (the on value is never taken from the body)',
    },
    writeEnabled: {
      count: 2,
      why: 'the toggle: enableWithBlockCheck for on, a plain write for off',
    },
  },
  'services/store-payment-config.service.ts': {
    forcePaymentOff: { count: 1, why: 'switches OFF only' },
  },
  'services/provider-activation.service.ts': {
    setProviderEnabled: { count: 1, why: 'the confirm step and the deactivate step' },
    forceProviderOff: { count: 1, why: 'switches OFF only' },
  },
  'services/shipping-carrier.service.ts': {
    forceCarrierOff: { count: 1, why: 'switches OFF only' },
    setDefaultCarrier: { count: 2, why: 'default flag; the on switch is not changed' },
  },
  'services/onboarding.service.ts': { create: { count: 2, why: 'manual: COD only' } },
  'services/onboarding-instapay.ts': {
    applyOnboardingInstapay: { count: 3, why: 'manual: InstaPay only' },
  },
  'services/provisioning.service.ts': {
    body: { count: 1, why: 'manual: the COD row of a new store' },
  },
};

const WRITE =
  /(paymentConfig|shippingCarrierConfig)\s*\.\s*(create|createMany|update|updateMany|upsert)\s*\(/g;
const SWITCH = /\b(isEnabled|enabled)\s*:/;
const FUNCTION_HEAD =
  /function\s+(\w+)|^[ \t]*(?:export\s+)?(?:async\s+)?(\w+)\s*\([^)]*\)\s*(?::\s*[^{=]+)?\{|(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\(/gm;

const KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'call',
  'return',
  'then',
  'map',
  'forEach',
]);

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) yield p;
  }
}

/** every write call that names the switch, counted per file and enclosing function */
function writeSites(): Record<string, Record<string, number>> {
  const found: Record<string, Record<string, number>> = {};
  for (const f of walk(SRC)) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(WRITE)) {
      if (!SWITCH.test(src.slice(m.index, m.index + 600))) continue;
      const heads = [...src.slice(0, m.index).matchAll(FUNCTION_HEAD)].filter(
        h => !KEYWORDS.has(h[1] || h[2] || h[3])
      );
      const last = heads[heads.length - 1];
      const fn = (last && (last[1] || last[2] || last[3])) || '(top level)';
      const file = relative(SRC, f);
      found[file] ??= {};
      found[file][fn] = (found[file][fn] ?? 0) + 1;
    }
  }
  return found;
}

describe('writers of the provider on switch', () => {
  it('only the listed functions write isEnabled / enabled, as many times as listed', () => {
    const actual = writeSites();
    const expected: Record<string, Record<string, number>> = {};
    for (const [file, fns] of Object.entries(ALLOWED)) {
      expected[file] = Object.fromEntries(Object.entries(fns).map(([fn, v]) => [fn, v.count]));
    }
    expect(
      actual,
      'a new or extra writer of the provider on switch: route it through enableWithBlockCheck (or justify it as manual) and list it here'
    ).toEqual(expected);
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
