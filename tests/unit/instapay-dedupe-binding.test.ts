/** INSTAPAY-AUTO-1a (review item 8): the shared dedupe D1 is bound in wrangler, substituted or dropped by the deploy script, never pointed at a placeholder or at the platform D1. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script
import { withDedupeBinding } from '../../scripts/ebda-cf-api-config.mjs';
import { instapayAutoReady } from '../../apps/api/src/lib/instapay-dedupe';
import { DEDUPE_SCHEMA_SQL } from '../../packages/shared/src/foundation/instapay-dedupe';

const WRANGLER = readFileSync(new URL('../../apps/api/wrangler.jsonc', import.meta.url), 'utf8');
const PLATFORM = '22222222-2222-4222-8222-222222222222';
const DEDUPE = '33333333-3333-4333-8333-333333333333';

const PLACEHOLDER = '11111111-1111-1111-1111-111111111111';
/** The committed binding as it was before it was provisioned: the placeholder id. */
const UNPROVISIONED = WRANGLER.replace(
  /(INSTAPAY_DEDUPE_DB[^{}]*"database_id": ")[^"]+/,
  `$1${PLACEHOLDER}`
);
const PROVISIONED_ID = '2b86d92e-f14a-4270-a646-225d8b2766f6';

describe('INSTAPAY_DEDUPE_DB binding', () => {
  it('wrangler.jsonc binds INSTAPAY_DEDUPE_DB to ebda-instapay-dedupe with its own migrations', () => {
    expect(WRANGLER).toMatch(/"binding":\s*"INSTAPAY_DEDUPE_DB"/);
    expect(WRANGLER).toMatch(/"database_name":\s*"ebda-instapay-dedupe"/);
    expect(WRANGLER).toContain('migrations/instapay-dedupe');
  });
  it('INSTAPAY-SETUP-1221: the committed binding carries the production database id, never a placeholder, and the deploy config keeps it as is', () => {
    expect(WRANGLER).toContain(`"database_id": "${PROVISIONED_ID}"`);
    expect(WRANGLER).not.toContain(PLACEHOLDER);
    const out = withDedupeBinding(WRANGLER, '', PLATFORM);
    expect(out).toContain('INSTAPAY_DEDUPE_DB');
    expect(out).toContain(PROVISIONED_ID);
  });
  it('INSTAPAY-SETUP-1221: the brain address and the HMAC secret are NOT in the public file; the deploy passes the address from a repository secret, which the public log masks', () => {
    expect(WRANGLER).not.toMatch(/"BRAIN_BRIDGE_URL"\s*:/);
    expect(WRANGLER).not.toMatch(/INSTAPAY_BRIDGE_SECRET"\s*:/);
    const wf = readFileSync(
      new URL('../../.github/workflows/cf-api-deploy.yml', import.meta.url),
      'utf8'
    );
    expect(wf).toContain('secrets.EBDA_BRAIN_BRIDGE_URL');
    expect(wf).not.toContain('vars.EBDA_BRAIN_BRIDGE_URL');
    expect(wf).toMatch(/--var "BRAIN_BRIDGE_URL:/);
  });
  it('INSTAPAY-SETUP-1221: the deploy workflow applies the dedupe migration whenever the deploy config carries the binding', () => {
    const wf = readFileSync(
      new URL('../../.github/workflows/cf-api-deploy.yml', import.meta.url),
      'utf8'
    );
    expect(wf).toContain('wrangler d1 migrations apply ebda-instapay-dedupe --remote');
    expect(wf).toContain(`grep -q '"INSTAPAY_DEDUPE_DB"' .wrangler.deploy.jsonc`);
    expect(wf).not.toMatch(/if:\s*\$\{\{\s*vars\.EBDA_INSTAPAY_DEDUPE_D1_ID/);
  });
  it('a failed dedupe migration still deploys with the binding, reports not ready, warns and alerts; the platform migration stays strict', () => {
    const wf = readFileSync(
      new URL('../../.github/workflows/cf-api-deploy.yml', import.meta.url),
      'utf8'
    );
    // the failed branch only records the failure: it never touches the deploy config, and the job goes on
    expect(wf).toMatch(
      /if ! npx wrangler d1 migrations apply ebda-instapay-dedupe --remote[^\n]*; then\n\s*echo "failed=true" >> "\$GITHUB_OUTPUT"\n\s*fi\n/
    );
    expect(wf).not.toContain('drop-dedupe');
    expect(wf).toContain('--var "INSTAPAY_DEDUPE_MIGRATION:');
    expect(wf).toContain("if: steps.dedupe.outputs.failed == 'true'");
    expect(wf).toContain('::warning title=InstaPay dedupe database not migrated::');
    expect(wf).toMatch(/run: npx wrangler d1 migrations apply ebda-platform --remote/);
    expect(instapayAutoReady({ INSTAPAY_DEDUPE_MIGRATION: 'failed' }).missing).toContain(
      'INSTAPAY_DEDUPE_SCHEMA'
    );
    expect(instapayAutoReady({ INSTAPAY_DEDUPE_MIGRATION: 'ok' }).missing).not.toContain(
      'INSTAPAY_DEDUPE_SCHEMA'
    );
  });
  it('the deploy config substitutes a provisioned id from the variable', () => {
    const out = withDedupeBinding(WRANGLER, DEDUPE, PLATFORM);
    expect(out).toContain(DEDUPE);
    expect(out).not.toContain(PROVISIONED_ID);
  });
  it('a placeholder id with the variable unset: the binding is dropped (never a placeholder in a deploy), the platform D1 stays', () => {
    const out = withDedupeBinding(UNPROVISIONED, '', PLATFORM);
    expect(out).not.toContain('INSTAPAY_DEDUPE_DB');
    expect(out).toContain('"binding": "PLATFORM_DB"');
  });
  it('a committed id equal to the platform D1 is refused', () => {
    expect(() => withDedupeBinding(WRANGLER, '', PROVISIONED_ID)).toThrow(/platform/);
  });
  it('refuses a malformed id, the placeholder, or the platform D1 id', () => {
    expect(() => withDedupeBinding(WRANGLER, 'nope', PLATFORM)).toThrow();
    expect(() =>
      withDedupeBinding(WRANGLER, '11111111-1111-1111-1111-111111111111', PLATFORM)
    ).toThrow();
    expect(() => withDedupeBinding(WRANGLER, PLATFORM, PLATFORM)).toThrow(/platform/);
  });
  it('rejects the platform D1 id even when its hex digits differ in case', () => {
    const platform = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    expect(() => withDedupeBinding(WRANGLER, platform.toUpperCase(), platform)).toThrow(
      /must not be the platform D1/
    );
  });
  it('rejects the zero UUID before it can be replaced by the platform D1 id', () => {
    expect(() =>
      withDedupeBinding(WRANGLER, '00000000-0000-0000-0000-000000000000', PLATFORM)
    ).toThrow(/provisioned D1 ebda-instapay-dedupe/);
  });
  it('the dedupe migration is byte-for-byte the vendored foundation schema', () => {
    const sql = readFileSync(
      new URL('../../packages/cf-schema/migrations/instapay-dedupe/0001_init.sql', import.meta.url),
      'utf8'
    );
    expect(sql).toContain(DEDUPE_SCHEMA_SQL);
  });
});
