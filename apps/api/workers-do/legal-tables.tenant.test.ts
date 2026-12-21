/**
 * Legal tables (Ruling LEGAL-4) on the platform D1, ported from tests/integration/legal-tables-rls.test.ts (Postgres retired).
 *
 * `legal_acceptances` and `legal_notice_deliveries` are USER-keyed; `legal_notice_sends` is platform-global. On Postgres RLS gave a
 * user only their own rows and the role grants made `legal_acceptances` append-only. D1 has neither: the one tenant layer is
 * `scopeForD1` (services/platform/router.ts, D1-SCOPE-1), which narrows a user-keyed model to the ambient user and refuses a write
 * for someone else. What has no D1 equivalent is kept as `it.fails` so the gap stays visible: consent evidence is NOT append-only
 * on D1 (no UPDATE/DELETE trigger, unlike billing_events). Change an `it.fails` to `it` the day a trigger lands.
 * Not ported (Postgres-only mechanisms): the role-grant and super_admin RLS-insert cases; the contextless-read-sees-none case waits
 * for D1-SCOPE-1b (contextless calls are only logged today).
 * DEPENDS ON #1671 (D1-SCOPE-1a): the three scoping cases are red without `scopeForD1` in the router.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { createPostgresRemovedClient, prisma, runWithRequestDb, withUser } from '@ebda/database';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';

const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };
const d1 = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
const sql = (q: string, ...b: unknown[]) => e.PLATFORM_DB.prepare(q).bind(...b);

const [A, B] = [crypto.randomUUID(), crypto.randomUUID()];
const doc = `terms-${crypto.randomUUID().slice(0, 6)}`;

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  // route the platform families to D1 (the cutover markers the router reads)
  for (const [i, k] of [
    'billing',
    'access',
    'platform',
    'inbox',
    'ai-usage',
    'analytics',
    'payments',
    'ops',
    'audit',
  ].entries())
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
    )
      .bind(`legal-marker-${i}`, `platform_cutover.${k}`)
      .run();
  for (const u of [A, B]) {
    await sql(
      "INSERT INTO legal_acceptances (id, user_id, doc_key, version, source) VALUES (?1, ?2, ?3, '1.0', 'signup')",
      crypto.randomUUID(),
      u,
      doc
    ).run();
    await sql(
      "INSERT INTO legal_notice_deliveries (id, user_id, doc_key, version) VALUES (?1, ?2, ?3, '1.0')",
      crypto.randomUUID(),
      u,
      doc
    ).run();
  }
});

describe('user-keyed legal tables are scoped to the ambient user (D09-033)', () => {
  it('legal_acceptances: a user sees only their own rows', async () => {
    const seen = await d1(() =>
      withUser(A, () => prisma.legalAcceptance.findMany({ where: { docKey: doc } }))
    );
    expect(seen.map(r => r.userId)).toEqual([A]);
  });

  it('legal_notice_deliveries: a user sees only their own rows', async () => {
    const seen = await d1(() =>
      withUser(A, () => prisma.legalNoticeDelivery.findMany({ where: { docKey: doc } }))
    );
    expect(seen.map(r => r.userId)).toEqual([A]);
  });

  it('a user cannot write a row for someone else, nor name them to read or update', async () => {
    await expect(
      d1(() =>
        withUser(A, () =>
          prisma.legalAcceptance.create({
            data: { userId: B, docKey: 'privacy', version: '1.0', source: 'signup' },
          })
        )
      )
    ).rejects.toThrow(/another user/);
    await expect(
      d1(() =>
        withUser(A, () =>
          prisma.legalNoticeDelivery.create({
            data: { userId: B, docKey: 'privacy', version: '1.0' },
          })
        )
      )
    ).rejects.toThrow(/another user/);
    await expect(
      d1(() => withUser(A, () => prisma.legalAcceptance.findMany({ where: { userId: B } })))
    ).rejects.toThrow(/another user/);
    await expect(
      d1(() =>
        withUser(A, () =>
          prisma.legalNoticeDelivery.updateMany({ where: { userId: B }, data: { status: 'sent' } })
        )
      )
    ).rejects.toThrow(/another user/);
    const wrote = await sql(
      "SELECT 1 FROM legal_acceptances WHERE user_id = ?1 AND doc_key = 'privacy'",
      B
    ).all();
    expect(wrote.results).toHaveLength(0);
    const status = await sql(
      'SELECT status FROM legal_notice_deliveries WHERE user_id = ?1 AND doc_key = ?2',
      B,
      doc
    ).first<{ status: string }>();
    expect(status?.status).toBe('queued');
  });
});

describe('legal_notice_sends is platform-global', () => {
  it('any signed-in user reads the send rows', async () => {
    await sql(
      "INSERT INTO legal_notice_sends (id, doc_key, version, sent_by) VALUES (?1, ?2, '1.0', 'op')",
      crypto.randomUUID(),
      doc
    ).run();
    const seen = await d1(() =>
      withUser(A, () => prisma.legalNoticeSend.findMany({ where: { docKey: doc } }))
    );
    expect(seen).toHaveLength(1);
  });
});

describe('consent evidence outlives the person (NZ-N27B)', () => {
  it('there is no FK from the legal tables to users, so a user delete cannot cascade into them', async () => {
    const victim = crypto.randomUUID();
    await sql(
      "INSERT INTO legal_acceptances (id, user_id, doc_key, version, source) VALUES (?1, ?2, 'terms', '1.0', 'signup')",
      crypto.randomUUID(),
      victim
    ).run(); // succeeds with no users row: nothing references users
    for (const t of ['legal_acceptances', 'legal_notice_deliveries'])
      expect(
        (await e.PLATFORM_DB.prepare(`PRAGMA foreign_key_list('${t}')`).all()).results,
        t
      ).toEqual([]);
  });
});

describe('legal_acceptances is append-only (GAP: not enforced on D1)', () => {
  it.fails('UPDATE of an acceptance is refused', async () => {
    await expect(
      sql("UPDATE legal_acceptances SET version = '9.9' WHERE user_id = ?1", A).run()
    ).rejects.toThrow();
  });

  it.fails('DELETE of an acceptance is refused', async () => {
    await expect(
      sql('DELETE FROM legal_acceptances WHERE user_id = ?1', A).run()
    ).rejects.toThrow();
  });
});
