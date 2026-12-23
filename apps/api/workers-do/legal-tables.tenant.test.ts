/**
 * Legal tables (Ruling LEGAL-4) on the platform D1, ported from tests/integration/legal-tables-rls.test.ts (Postgres retired).
 *
 * `legal_notice_sends` is platform-global. On Postgres the role grants made `legal_acceptances` append-only; on D1 that rule is
 * platform migration 0030 (triggers; erasure and retention still pass). The per-user scoping cases belong with the router change
 * that scopes the user-keyed models (#1671) and are not in this file.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { createPostgresRemovedClient, prisma, runWithRequestDb, withUser } from '@ebda/database';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { erasePlatformSubject, type D1Like } from '../src/cf/erasure/platform-subject';
import { runLegalEvidenceRetention } from '../src/services/legal-evidence-retention';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';

const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };
const d1 = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
const sql = (q: string, ...b: unknown[]) => e.PLATFORM_DB.prepare(q).bind(...b);

const [A, B] = [crypto.randomUUID(), crypto.randomUUID()]; // two users with rows: the refusals leave both in place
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

describe('legal_acceptances is append-only (APPEND-ONLY-1222, platform 0030)', () => {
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

  it('user_id cannot be moved to another person or to a made-up value', async () => {
    for (const to of [
      B,
      'erased',
      'erased:x',
      `erased:${'z'.repeat(36)}`,
      `erased:${'0'.repeat(36)}`,
      `ERASED:${crypto.randomUUID()}`,
    ])
      await expect(
        sql('UPDATE legal_acceptances SET user_id = ?2 WHERE user_id = ?1', A, to).run(),
        to
      ).rejects.toThrow(/append-only/);
  });

  it('the real erasure still works, and an erased row cannot be re-labelled afterwards', async () => {
    const u = crypto.randomUUID();
    const id = crypto.randomUUID();
    await sql(
      "INSERT INTO legal_acceptances (id, user_id, doc_key, version, source, ip, user_agent) VALUES (?1, ?2, 'terms', '2.0', 'signup', '1.2.3.4', 'ua')",
      id,
      u
    ).run();
    const { pseudonym } = await erasePlatformSubject(e.PLATFORM_DB as unknown as D1Like, {
      userId: u,
      email: null,
    });
    expect(
      await sql(
        'SELECT user_id, ip, user_agent, doc_key, version FROM legal_acceptances WHERE id = ?1',
        id
      ).first()
    ).toEqual({ user_id: pseudonym, ip: null, user_agent: null, doc_key: 'terms', version: '2.0' });
    for (const to of [u, `erased:${crypto.randomUUID()}`])
      await expect(
        sql('UPDATE legal_acceptances SET user_id = ?2 WHERE id = ?1', id, to).run()
      ).rejects.toThrow(/append-only/);
  });

  it('the real retention job still works: ip NULLed after 12 months, the row deleted after 7 years', async () => {
    const [recent, old] = [crypto.randomUUID(), crypto.randomUUID()];
    const day = 86_400_000;
    for (const [id, age] of [
      [recent, 400 * day],
      [old, 8 * 365 * day],
    ] as const)
      await sql(
        "INSERT INTO legal_acceptances (id, user_id, doc_key, version, source, ip, accepted_at) VALUES (?1, ?2, 'terms', '0.1', 'signup', '1.2.3.4', ?3)",
        id,
        crypto.randomUUID(),
        Date.now() - age
      ).run();
    await runLegalEvidenceRetention(Date.now(), async (q, ...p) => {
      const r = await sql(q, ...p).run();
      return r.meta.changes;
    });
    expect(await sql('SELECT ip FROM legal_acceptances WHERE id = ?1', recent).first()).toEqual({
      ip: null,
    });
    expect(await sql('SELECT 1 FROM legal_acceptances WHERE id = ?1', old).first()).toBeNull();
  });
});
