/**
 * Which files may write the "on" switch of a payment gateway or a shipping carrier. A provider an admin turned off stays off at the
 * OFF -> ON write itself (`enableWithBlockCheck`), so a new writer of `isEnabled` / `enabled` must be added here on purpose, with its
 * reason: the guarded ones route through the block check, the manual ones (COD, InstaPay, manual delivery) have nothing to block.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '../../apps/api/src');

/** file -> function -> number of create / update / upsert calls on the two models, with the reason the function may make them */
const ALLOWED: Record<string, Record<string, { count: number; why: string }>> = {
  'routes/payment-settings.routes.ts': {
    'POST /store/:storeId': {
      count: 2,
      why: 'create: assertProviderMayTurnOn runs before an enabled create',
    },
    'PUT /store/:storeId/:provider': {
      count: 1,
      why: 'the activation ledger revert: switches OFF only, when the ledger row cannot be written (#782)',
    },
    'PUT /store/:storeId/:provider/credentials': {
      count: 3,
      why: 'the credentials save (the switch is never taken from the body; it only ever goes OFF here)',
    },
    'POST /store/:storeId/:provider/test': { count: 1, why: 'stores the test result only' },
    writeEnabled: {
      count: 3,
      why: 'the toggle: enableWithBlockCheck for on, a plain write for off, a conditional touch for already-on, and the ledger revert (OFF only)',
    },
  },
  'services/payment-providers/provider-health.ts': {
    persistHealth: { count: 1, why: 'health fields only' },
  },
  'services/store-payment-config.service.ts': {
    forcePaymentOff: { count: 1, why: 'switches OFF only' },
    writePaymentConfigUpdate: {
      count: 2,
      why: 'the settings save: reached for an off -> on change only through enableWithBlockCheck, and without the switch for an already-on provider',
    },
  },
  'services/provider-activation.service.ts': {
    setProviderEnabled: { count: 1, why: 'the confirm step and the deactivate step' },
    forceProviderOff: { count: 1, why: 'switches OFF only' },
    runTestForStore: { count: 1, why: 'stores the test result only' },
  },
  'services/shipping-carrier.service.ts': {
    forceCarrierOff: { count: 1, why: 'switches OFF only' },
    saveCarrierConfig: {
      count: 2,
      why: 'the Postgres save: reached for an off -> on change only through enableWithBlockCheck (upsertCarrierConfig)',
    },
    upsertCarrierConfigOnDo: {
      count: 3,
      why: 'the Durable Object save: same entry point, compare-and-swap on updatedAt',
    },
    rotateWebhookSecret: { count: 2, why: 'credentials only' },
    setDefaultCarrier: {
      count: 3,
      why: 'default flag (2); plus one compare-and-swap on updatedAt that stamps the inherited auto-book choice into settings; the on switch is not changed',
    },
    testConnection: { count: 1, why: 'stores the test result only' },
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
const FUNCTION_HEAD =
  /function\s+(\w+)|^[ \t]*(?:export\s+)?(?:private\s+|public\s+)?(?:async\s+)?(\w+)\s*\([^)]*\)\s*(?::\s*[^{=]+)?\{|(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\(|router\s*\.\s*(get|post|put|patch|delete)\s*\(\s*(['"`])([^'"`]+)\5|^[ \t]*(?:private\s+|public\s+)?(?:async\s+)?(\w+)<\s*$|^  (?:private\s+|public\s+)?async\s+(\w+)\s*[(<]/gm;

/** the name a head match goes by: a function, a generic method, or `METHOD /path` for an express route handler */
const headName = (h: RegExpMatchArray): string =>
  h[1] || h[2] || h[3] || h[7] || h[8] || (h[4] ? `${h[4].toUpperCase()} ${h[6]}` : '');

const KEYWORDS = new Set([
  'raced',
  'plan',
  'existing',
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

/** EVERY create / update / upsert on the two models, whatever its data looks like (a variable, a spread, a shorthand), per file and enclosing function */
function writeSites(): Record<string, Record<string, number>> {
  const found: Record<string, Record<string, number>> = {};
  for (const f of walk(SRC)) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(WRITE)) {
      const heads = [...src.slice(0, m.index).matchAll(FUNCTION_HEAD)].filter(
        h => !KEYWORDS.has(headName(h))
      );
      const last = heads[heads.length - 1];
      const fn = (last && headName(last)) || '(top level)';
      const file = relative(SRC, f);
      found[file] ??= {};
      found[file][fn] = (found[file][fn] ?? 0) + 1;
    }
  }
  return found;
}

describe('writers of the provider on switch', () => {
  it('only the listed functions write the payment / carrier config rows, as many times as listed', () => {
    const actual = writeSites();
    const expected: Record<string, Record<string, number>> = {};
    for (const [file, fns] of Object.entries(ALLOWED)) {
      expected[file] = Object.fromEntries(Object.entries(fns).map(([fn, v]) => [fn, v.count]));
    }
    expect(
      actual,
      'a new or extra write of a payment or carrier config row: keep the on switch behind enableWithBlockCheck (or justify it as manual / not the switch) and list it here'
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
