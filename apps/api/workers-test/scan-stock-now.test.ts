/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * "Scan now" on the built Worker: the owner of a shop starts each stock scan once an hour. The owner of another shop and a staff
 * member of the same shop are refused, and a refused call never uses up the hour of the shop.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/scan-stock-now.test.ts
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

const KINDS = ['reorder', 'low-stock', 'deadstock'] as const;
const STAFF = 'role-staff-scan-now';

describe.skipIf(ENV_DB())('scan stock now', () => {
  let mine: Merchant;
  let other: Merchant;
  let staffToken = '';
  const scan = (kind: string, token: string) =>
    call(`/stores/${mine.storeId}/stock/${kind}-scan/run-now`, { method: 'POST', token, body: {} });

  beforeAll(async () => {
    mine = await bootstrapMerchant('scannowmine', { live: false, look: false });
    other = await bootstrapMerchant('scannowotherone', { live: false, look: false });
    // a real member of the shop: only the role stands between them and the scan
    await db
      .prepare('INSERT INTO store_staff (id, store_id, user_id) VALUES (?1, ?2, ?3)')
      .bind('staff-scan-now', mine.storeId, STAFF)
      .run();
    await authState(`user:tv:${STAFF}`, [['set', `user:tv:${STAFF}`, '0', {}]]);
    staffToken = await accessToken({ userId: STAFF, jti: 'j-scan-now-staff', role: 'staff' });
  }, 120_000);

  it.each(KINDS)(
    '%s: another shop and a staff member are refused, the owner runs it once an hour',
    async kind => {
      const stranger = await scan(kind, other.token);
      expect(stranger.status, stranger.text).toBe(403);
      expect(stranger.json.error.message).toBe('You do not have access to this store');

      const staff = await scan(kind, staffToken);
      expect(staff.status, staff.text).toBe(403);
      expect(staff.json.error.code).toBe('FORBIDDEN');

      const first = await scan(kind, mine.token);
      expect(first.status, first.text).toBe(202);

      const again = await scan(kind, mine.token);
      expect(again.status, again.text).toBe(429);
      expect(again.json.error.details.messageAr).toContain('آخر ساعة');
    },
    60_000
  );

  it('no sign-in: refused', async () => {
    const res = await call(`/stores/${mine.storeId}/stock/reorder-scan/run-now`, {
      method: 'POST',
      body: {},
    });
    expect(res.status).toBe(401);
  });
});
