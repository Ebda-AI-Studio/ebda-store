/**
 * Legal tables (Ruling LEGAL-4) on the platform D1, ported from tests/integration/legal-tables-rls.test.ts (Postgres retired).
 *
 * `legal_acceptances` and `legal_notice_deliveries` are USER-keyed; `legal_notice_sends` is platform-global. On Postgres RLS gave a
 * user only their own rows and the role grants made `legal_acceptances` append-only. D1 has neither: the one tenant layer is
 * `scopeForD1` (services/platform/router.ts, D1-SCOPE-1), which narrows a user-keyed model to the ambient user and refuses a write
 * for someone else. The role-grant append-only rule is platform migration 0029 (triggers; erasure and retention still pass).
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

describe('legal_acceptances is append-only (APPEND-ONLY-1222, platform 0029)', () => {
  it('UPDATE of the evidence columns is refused', async () => {
    for (const set of [
      "version = '9.9'",
      "doc_key = 'x'",
      'accepted_at = 1',
      "source = 'notice_ack'",
    ])
      await expect(
        sql(`UPDATE legal_acceptances SET ${set} WHERE user_id = ?1`, A).run(),
        set
      ).rejects.toThrow(/append-only/);
  });

  it('DELETE of a recent acceptance is refused', async () => {
    await expect(sql('DELETE FROM legal_acceptances WHERE user_id = ?1', A).run()).rejects.toThrow(
      /kept for 7 years/
    );
  });

  it('erasure and retention still work: user_id pseudonymised, ip and user_agent NULLed, a row past 7 years deleted', async () => {
    const [u, old] = [crypto.randomUUID(), crypto.randomUUID()];
    const id = crypto.randomUUID();
    await sql(
      "INSERT INTO legal_acceptances (id, user_id, doc_key, version, source, ip, user_agent) VALUES (?1, ?2, 'terms', '2.0', 'signup', '1.2.3.4', 'ua')",
      id,
      u
    ).run();
    await sql(
      'UPDATE legal_acceptances SET user_id = ?2, ip = NULL, user_agent = NULL WHERE id = ?1',
      id,
      `erased:${id}`
    ).run();
    expect(
      await sql(
        'SELECT user_id, ip, doc_key, version FROM legal_acceptances WHERE id = ?1',
        id
      ).first()
    ).toEqual({ user_id: `erased:${id}`, ip: null, doc_key: 'terms', version: '2.0' });
    const eightYearsMs = 8 * 365 * 86_400_000;
    await sql(
      "INSERT INTO legal_acceptances (id, user_id, doc_key, version, source, accepted_at) VALUES (?1, ?2, 'terms', '0.1', 'signup', ?3)",
      old,
      u,
      Date.now() - eightYearsMs
    ).run();
    await sql('DELETE FROM legal_acceptances WHERE id = ?1', old).run();
    expect(await sql('SELECT 1 FROM legal_acceptances WHERE id = ?1', old).all()).toMatchObject({
      results: [],
    });
  });
});
