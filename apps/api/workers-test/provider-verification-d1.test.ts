/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * PROVIDER VERIFICATION CONFIRM on workerd, the BUILT Worker and the real platform D1 schema, Postgres absent (Rule M11). The claim is
 * ONE conditional statement (`updateMany where readyAt is set and verifiedAt is null`, whose count is D1 `changes()` since the
 * prisma-lite fix of #1298), not a lock: two concurrent super-admin confirms of a ready provider give exactly one 200 and one 409
 * `NOT_READY`, and the verification is written once. Over HTTP, asserted on the D1 row:
 *   - a provider that is not ready (no counted live evidence yet) is 409 `NOT_READY` and nothing is written;
 *   - two concurrent confirms of a ready provider: one wins, one is refused, `verified_at` and `verified_by_id` are set once;
 *   - a later confirm is refused and the stored verification is untouched.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { authState, identityAccessToken } from './helpers';
import { call } from './merchant-fixture';

const e = env as unknown as {
  E2E_DB: string;
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
};
const MARKER_KEYS = [
  'platform_cutover.billing',
  'platform_cutover.access',
  'platform_cutover.platform',
  'platform_cutover.inbox',
  'platform_cutover.ai-usage',
  'platform_cutover.analytics',
  'platform_cutover.payments',
  'platform_cutover.ops',
  'platform_cutover.audit',
  'customer_auth_cutover.__all',
];
// Kashier is already verified in the catalog (ALREADY_VERIFIED); Fawry is the unverified provider the flow is for
const PROVIDER = 'fawry';
const row = () =>
  e.PLATFORM_DB.prepare(
    'SELECT ready_at, verified_at, verified_by_id FROM provider_verifications WHERE provider = ?1'
  )
    .bind(PROVIDER)
    .first<{
      ready_at: number | null;
      verified_at: number | null;
      verified_by_id: string | null;
    }>();

describe.skipIf(e.E2E_DB === '1')('provider verification confirm on workerd + D1', () => {
  let su = '';
  const confirm = () =>
    call(`/admin/provider-verification/${PROVIDER}/confirm`, {
      method: 'POST',
      token: su,
      body: {},
    });

  it('fixture: platform migrations, markers and a super admin', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const [i, k] of MARKER_KEYS.entries())
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
      )
        .bind(`pv-marker-${i}`, k)
        .run();
    await authState('user:tv:super-pv', [['set', 'user:tv:super-pv', '0', {}]]);
    su = await identityAccessToken({ sub: 'super-pv', stores: [], pa: 'super_admin' });
  });

  it('NOT READY: a provider with no counted live evidence is 409 NOT_READY and nothing is written', async () => {
    const none = await confirm();
    expect(none.status, none.text).toBe(409);
    expect(none.json.error.code).toBe('NOT_READY');
    expect(await row()).toBeNull();
    // evidence exists but the provider never reached "ready": still refused, still unverified
    await e.PLATFORM_DB.prepare(
      'INSERT INTO provider_verifications (provider, kind, success_count) VALUES (?1, ?2, 2)'
    )
      .bind(PROVIDER, 'payments')
      .run();
    const early = await confirm();
    expect(early.status, early.text).toBe(409);
    expect(early.json.error.code).toBe('NOT_READY');
    expect((await row())?.verified_at).toBeNull();
  });

  it('two concurrent confirms of a READY provider: exactly one 200 and one 409, the verification written once', async () => {
    await e.PLATFORM_DB.prepare(
      'UPDATE provider_verifications SET ready_at = ?2 WHERE provider = ?1'
    )
      .bind(PROVIDER, Date.now() - 1000)
      .run();
    const [a, b] = await Promise.all([confirm(), confirm()]);
    const codes = [a.status, b.status].sort();
    expect(codes, `${a.text} | ${b.text}`).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.json.error.code).toBe('NOT_READY');
    const v = await row();
    expect(v?.verified_at).toBeGreaterThan(0);
    expect(v?.verified_by_id).toBeTruthy();
  });

  it('a later confirm is refused and the stored verification is untouched', async () => {
    const before = await row();
    const r = await confirm();
    expect(r.status, r.text).toBe(409);
    expect(await row()).toEqual(before);
  });
});
