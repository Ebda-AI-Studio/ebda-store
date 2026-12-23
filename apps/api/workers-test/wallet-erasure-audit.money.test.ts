/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';
import { doRead } from './do-read';
import { accessToken, authState } from './helpers';

// ERASE-AUDIT-ROW-1223: a shopper of a StoreDO shop erases their account while their wallet holds credit. The forfeit is in the
// wallet ledger; the shop's audit log must carry the `customer.wallet.erased` entry too.
const e = env as unknown as {
  PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  KV_CACHE: { delete(k: string): Promise<void> };
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): { authOp(s: string, op: string, a: string): Promise<{ ok: boolean }> };
  };
};

let shop: Merchant;
const shopperId = crypto.randomUUID();
let token = '';

describe('erasing a shopper who has wallet credit', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('wallet-audit', {
      afterCreate: async storeId => {
        await e.PLATFORM_DB.prepare(
          'INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, 1, ?4)'
        )
          .bind(`wallet-audit-${storeId}`, storeId, 'customer_wallet', Date.now())
          .run();
        await e.KV_CACHE.delete(`cache:features:store:v3:${storeId}`);
      },
    });
    const vtoken = `${shop.storeId}~${'a'.repeat(64)}`;
    const vhash = [
      ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(vtoken))),
    ]
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
    const stub = e.STORE_DO.get(e.STORE_DO.idFromName(shop.storeId));
    const registered = await stub.authOp(
      shop.storeId,
      'register',
      JSON.stringify({
        id: shopperId,
        email: 'wallet-buyer@exit-test.invalid',
        passwordHash: 'x'.repeat(60),
        firstName: 'Wallet',
        lastName: 'Buyer',
        verification: { tokenHash: vhash, expiresAt: Date.now() + 3_600_000, rowId: 'v-wa' },
      })
    );
    expect(registered.ok, JSON.stringify(registered)).toBe(true);
    const verified = await call('/auth/verify-email', { method: 'POST', body: { token: vtoken } });
    expect(verified.status, verified.text).toBe(200);
    await authState(`user:tv:${shopperId}`, [['set', `user:tv:${shopperId}`, '0', {}]]);
    token = await accessToken({
      userId: shopperId,
      jti: 'j-wallet-audit',
      role: 'customer',
      storeId: shop.storeId,
    });
    const credit = await call(`/stores/${shop.storeId}/customers/${shopperId}/wallet/adjustments`, {
      method: 'POST',
      token: shop.token,
      body: { amount: 2500, note: 'goodwill', idempotencyKey: crypto.randomUUID() },
    });
    expect(credit.status, credit.text).toBe(201);
  }, 120_000);

  it('writes one customer.wallet.erased entry with the forfeited amount and no personal details', async () => {
    const erased = await call('/auth/me/erase', {
      method: 'POST',
      token,
      headers: { 'x-store-id': shop.storeId },
    });
    expect(erased.status, erased.text).toBe(200);
    const rows = await doRead(shop.storeId, 'AuditLog', {
      where: { storeId: shop.storeId, action: 'customer.wallet.erased' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ resourceType: 'user', resourceId: shopperId });
    const details =
      typeof rows[0]!.details === 'string' ? JSON.parse(rows[0]!.details) : rows[0]!.details;
    expect(details).toEqual({
      actor: shopperId,
      reason: 'account_erasure',
      forfeitedFils: 2500,
      notesScrubbed: expect.any(Boolean),
    });
    expect(JSON.stringify(rows[0])).not.toContain('wallet-buyer@');
  }, 90_000);
});
