/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Suspend and reinstate a shop, on the built Worker: only the platform team can do it, the reason it wrote reaches the owner of
 * that shop, and nobody else reads it. The owner of another shop, the owner of the shop itself and a staff member are refused, and
 * a refused call changes nothing.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/store-suspension-reason.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { accessToken, authState, ENV_DB } from './helpers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

const db = (
  env as unknown as {
    PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  }
).PLATFORM_DB;

const STAFF = 'role-staff-suspension';
const SUPER = 'super-suspension';
const REASON = 'The shop sells items we do not allow';

describe.skipIf(ENV_DB())('suspend and reinstate with a reason', () => {
  let mine: Merchant;
  let other: Merchant;
  const tokens = { staff: '', super: '' };
  const setStatus = (token: string, body: Record<string, unknown>) =>
    call(`/stores/${mine.storeId}/status`, { method: 'PATCH', token, body });
  const suspension = (token: string) => call(`/stores/${mine.storeId}/suspension`, { token });

  beforeAll(async () => {
    mine = await bootstrapMerchant('suspendmine');
    other = await bootstrapMerchant('suspendotherone', { live: false, look: false });
    await db
      .prepare('INSERT INTO store_staff (id, store_id, user_id) VALUES (?1, ?2, ?3)')
      .bind('staff-suspension', mine.storeId, STAFF)
      .run();
    for (const id of [STAFF, SUPER])
      await authState(`user:tv:${id}`, [['set', `user:tv:${id}`, '0', {}]]);
    tokens.staff = await accessToken({ userId: STAFF, jti: 'j-susp-staff', role: 'staff' });
    tokens.super = await accessToken({ userId: SUPER, jti: 'j-susp-super', role: 'super_admin' });
  }, 120_000);

  const refusedForAll = async (status: 'active' | 'suspended') => {
    for (const token of [other.token, mine.token, tokens.staff]) {
      const res = await setStatus(token, { status, reason: 'not mine to write' });
      expect(res.status, res.text).toBe(403);
      expect(res.json.error.code).toBe('FORBIDDEN');
    }
  };

  it('nobody but the platform team suspends a shop', async () => {
    await refusedForAll('suspended');
    expect((await suspension(mine.token)).json.data.suspended).toBe(false);
  }, 60_000);

  it('the owner reads the reason; the owner of another shop does not', async () => {
    const done = await setStatus(tokens.super, { status: 'suspended', reason: REASON });
    expect(done.status, done.text).toBe(200);
    expect((await suspension(mine.token)).json.data).toMatchObject({
      suspended: true,
      reason: REASON,
    });
    const stranger = await suspension(other.token);
    expect(stranger.status, stranger.text).toBe(403);
    expect(stranger.text).not.toContain(REASON);
  }, 60_000);

  it('nobody but the platform team brings it back', async () => {
    await refusedForAll('active');
    expect((await suspension(mine.token)).json.data.suspended).toBe(true);
    const back = await setStatus(tokens.super, { status: 'active' });
    expect(back.status, back.text).toBe(200);
    expect((await suspension(mine.token)).json.data.suspended).toBe(false);
  }, 60_000);
});
