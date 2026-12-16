/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * InstaPay auto-confirm of a subscription receipt (Ruling INSTAPAY-AUTO-1) on workerd + D1 (Rule M11): the BUILT Worker, the real
 * platform D1 schema, the real platform-global dedupe D1 (INSTAPAY_DEDUPE_DB), a real StoreDO, Postgres absent. Nothing is stubbed on
 * the money path: the receipt "read" is the typed auto read the extract job stores, seeded as data; the decision job runs through the
 * Workflow exactly as production does. Asserted on D1 rows:
 *   - the global switch OFF (the default): nothing auto-confirms, nothing is recorded, the dedupe index holds nothing;
 *   - LIVE + a fully matching receipt: ONE manual_payment ledger row, the subscription is activated, the decision row is auto_confirmed;
 *   - the same event run again and a second event for the same claim: still ONE ledger row (replay-safe, idempotent);
 *   - a wrong amount (one piastre short), a wrong receiving handle, a reference held by another product and a reused image: no confirm, no ledger row;
 *   - the brain's signed not-received tap: bad signature 401 with nothing written, a valid tap reverts ONCE (a replay is
 *     already_reverted), and the flood guard answers 429 past its per-IP ceiling.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEDUPE_SCHEMA_SQL, signBridge } from '@ebda/shared';
import { bootstrapMerchant, type Merchant } from './merchant-fixture';

const e = env as unknown as {
  E2E_DB: string;
  PLATFORM_DB: D1Database;
  INSTAPAY_DEDUPE_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  JOBS_WORKFLOW: {
    create(o: { id: string; params: unknown }): Promise<{ id: string }>;
    get(id: string): Promise<{
      status(): Promise<{ status: string; error?: unknown; output?: unknown }>;
    }>;
  };
};

const HANDLE = 'ebda@instapay';
const SECRET = 'workers-test-instapay-bridge-secret';
const MODE_KEY = 'instapay.auto_confirm.mode';

const one = async <T>(sql: string, ...p: unknown[]) =>
  (await e.PLATFORM_DB.prepare(sql)
    .bind(...p)
    .first()) as T;
const all = async <T>(sql: string, ...p: unknown[]) =>
  (
    (await e.PLATFORM_DB.prepare(sql)
      .bind(...p)
      .all()) as { results: T[] }
  ).results;
const setMode = (mode: 'off' | 'live') =>
  e.PLATFORM_DB.prepare(
    "INSERT OR REPLACE INTO system_settings (id, key, value, category, is_public) VALUES ('iac-mode', ?1, ?2, 'billing', 0)"
  )
    .bind(MODE_KEY, JSON.stringify({ mode }))
    .run();

let seq = 0;
const uuid = () =>
  `00000000-0000-4000-8000-${String(Date.now() % 1e6)}${String(++seq).padStart(6, '0')}`;

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

type Seed = { amountMinor?: number; handle?: string; reference?: string; sha?: string };
/** A pending InstaPay subscription claim + its submitted receipt whose typed auto read is `read`, as the extract job stores it. */
async function seedClaim(storeId: string, expectedMinor: number, s: Seed = {}) {
  const claimId = uuid();
  const receiptId = uuid();
  const reference = s.reference ?? String(100000000000 + ((++seq * 7919) % 899999999999));
  const sha = s.sha ?? (await sha256Hex(receiptId));
  const read = {
    extract: {
      amountMinor: s.amountMinor ?? expectedMinor,
      recipientHandle: s.handle ?? HANDLE,
      transferredAt: Date.now() - 3_600_000,
      reference,
    },
    flags: { looksEdited: false, suspiciousText: false, confidence: 0.95 },
  };
  await e.PLATFORM_DB.prepare(
    "INSERT INTO manual_payment_claims (id, store_id, plan_code, billing_interval, amount_minor, method, payment_reference, payer_reference, status, created_at) VALUES (?1, ?2, 'growth', 'monthly', ?3, 'instapay', ?4, ?5, 'pending', ?6)"
  )
    .bind(
      claimId,
      storeId,
      expectedMinor,
      `EBD-${receiptId.slice(-6)}`,
      reference, // the merchant's typed reference (unique per method): the decision requires it to equal the one read off the image
      Date.now() - 1000
    )
    .run();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO instapay_receipts (id, store_id, kind, claim_id, storage_key, mime_type, size_bytes, sha256, extraction_status, extracted, status, reference, reference_key) VALUES (?1, ?2, 'subscription', ?3, 'k', 'image/png', 10, ?4, 'done', ?5, 'submitted', ?6, ?6)"
  )
    .bind(receiptId, storeId, claimId, sha, JSON.stringify({ auto: { read, at: 'x' } }), reference)
    .run();
  return { claimId, receiptId, reference, sha };
}

async function decide(storeId: string, claimId: string) {
  const id = `iac-${crypto.randomUUID()}`;
  await e.JOBS_WORKFLOW.create({
    id,
    params: {
      fn: 'instapay-auto-confirm',
      event: {
        name: 'instapay/auto-confirm.requested',
        id,
        data: { storeId, claimId },
      },
    },
  });
  const inst = await e.JOBS_WORKFLOW.get(id);
  for (let i = 0; i < 200; i++) {
    const st = await inst.status();
    if (['complete', 'errored', 'terminated'].includes(st.status)) return st;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('the auto-confirm job did not finish');
}

const ledgerRows = async (storeId: string) =>
  (
    await one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM billing_events WHERE store_id = ?1 AND type = 'manual_payment'",
      storeId
    )
  ).n;
const decisionOf = (claimId: string) =>
  one<{
    state: string;
    reasons: string;
    expected_amount_minor: number;
    billing_event_id: string | null;
    id: string;
  } | null>(
    'SELECT id, state, reasons, expected_amount_minor, billing_event_id FROM instapay_auto_confirmations WHERE claim_id = ?1',
    claimId
  );
const dedupeRows = async () =>
  (
    (await e.INSTAPAY_DEDUPE_DB.prepare('SELECT COUNT(*) AS n FROM instapay_dedupe').first()) as {
      n: number;
    }
  ).n;
const subscription = (storeId: string) =>
  one<{ plan_code: string; status: string }>(
    'SELECT plan_code, status FROM store_subscriptions WHERE store_id = ?1',
    storeId
  );

describe.skipIf(e.E2E_DB === '1')('InstaPay auto-confirm, workerd + D1', () => {
  let m: Merchant;
  let expectedMinor = 0;
  let confirmedClaim = { claimId: '', receiptId: '', reference: '', sha: '' };

  it('fixture: a merchant, the platform + dedupe schemas, the switch left at its default (off)', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const stmt of DEDUPE_SCHEMA_SQL.split(';').filter(x => x.trim()))
      await e.INSTAPAY_DEDUPE_DB.prepare(stmt).run();
    m = await bootstrapMerchant('iac', { live: false, look: false });
    expect(
      (await subscription(m.storeId))?.plan_code,
      'the store has a subscription row'
    ).toBeTruthy();
    expect(await dedupeRows()).toBe(0);
  });

  it('SWITCH OFF (the default): a fully matching receipt is NOT confirmed; nothing is recorded and the dedupe index stays empty', async () => {
    // the expected amount is whatever the one VAT seam quotes for the plan: read it from a decision, then use it for the matching cases
    const probe = await seedClaim(m.storeId, 1);
    const res = await decide(m.storeId, probe.claimId);
    expect(res.status, JSON.stringify(res)).toBe('complete');
    const d = (await decisionOf(probe.claimId))!;
    expectedMinor = d.expected_amount_minor;
    expect(expectedMinor).toBeGreaterThan(1);
    const off = await seedClaim(m.storeId, expectedMinor);
    const out = await decide(m.storeId, off.claimId);
    expect(out.status, JSON.stringify(out)).toBe('complete');
    const row = (await decisionOf(off.claimId))!;
    expect(row.state).toBe('needs_human');
    expect(JSON.parse(row.reasons)).toContain('KILL_GLOBAL');
    expect(await ledgerRows(m.storeId)).toBe(0);
    expect((await subscription(m.storeId))?.status).not.toBe('active');
    expect(
      (
        await one<{ status: string }>(
          'SELECT status FROM manual_payment_claims WHERE id = ?1',
          off.claimId
        )
      ).status
    ).toBe('pending');
    expect(await dedupeRows()).toBe(0);
  });

  it('auto loses the take to a person who REJECTED or is reviewing the claim (still pending): nothing is auto-confirmed and its dedupe hold is RELEASED (the confirmed-in-the-gap case, hold KEPT, is workers-do/instapay-auto-confirm-d1.test.ts)', async () => {
    await setMode('live');
    const before = await ledgerRows(m.storeId);
    const dedupeBefore = await dedupeRows();
    const c = await seedClaim(m.storeId, expectedMinor);
    await e.PLATFORM_DB.prepare(
      "UPDATE manual_payment_claims SET reviewed_by = 'a-person', reviewed_at = ?2 WHERE id = ?1"
    )
      .bind(c.claimId, Date.now())
      .run();
    const out = await decide(m.storeId, c.claimId);
    expect(out.status, JSON.stringify(out)).toBe('complete');
    const row = (await decisionOf(c.claimId))!;
    expect(row.state, row.reasons).toBe('needs_human');
    expect(row.reasons, 'no mismatch reason: it was the TAKE that lost, not a check').toBe('[]');
    expect(row.billing_event_id).toBeNull();
    expect(await ledgerRows(m.storeId)).toBe(before);
    const claim = await one<{ status: string; reviewed_by: string }>(
      'SELECT status, reviewed_by FROM manual_payment_claims WHERE id = ?1',
      c.claimId
    );
    expect(claim).toMatchObject({ status: 'pending', reviewed_by: 'a-person' }); // the person's take is untouched
    expect(await dedupeRows()).toBe(dedupeBefore); // the hold this decision made was released
  });

  it('LIVE: a matching receipt confirms ONCE: one ledger row, the plan is activated, the decision row is auto_confirmed', async () => {
    await setMode('live');
    confirmedClaim = await seedClaim(m.storeId, expectedMinor);
    const out = await decide(m.storeId, confirmedClaim.claimId);
    expect(out.status, JSON.stringify(out)).toBe('complete');
    const row = (await decisionOf(confirmedClaim.claimId))!;
    const dbg = JSON.stringify([
      await one(
        'SELECT * FROM instapay_auto_confirmations WHERE claim_id = ?1',
        confirmedClaim.claimId
      ),
      await one(
        'SELECT extracted, extraction_status FROM instapay_receipts WHERE claim_id = ?1',
        confirmedClaim.claimId
      ),
    ]);
    expect(row.state, dbg).toBe('auto_confirmed');
    expect(JSON.parse(row.reasons)).toEqual([]);
    expect(row.billing_event_id).toBeTruthy();
    expect(await ledgerRows(m.storeId)).toBe(1);
    const sub = (await subscription(m.storeId))!;
    expect(sub.plan_code).toBe('growth');
    expect(sub.status).toBe('active');
    expect(await dedupeRows()).toBe(2); // the reference and the image, held by this payment
  });

  it('REPLAY: the same event again, and a second event for the same claim, change nothing (one ledger row, one decision row)', async () => {
    for (let i = 0; i < 2; i++) {
      const out = await decide(m.storeId, confirmedClaim.claimId);
      expect(out.status, JSON.stringify(out)).toBe('complete');
    }
    expect(await ledgerRows(m.storeId)).toBe(1);
    const rows = await all<{ id: string }>(
      'SELECT id FROM instapay_auto_confirmations WHERE claim_id = ?1',
      confirmedClaim.claimId
    );
    expect(rows).toHaveLength(1);
    expect((await decisionOf(confirmedClaim.claimId))!.state).toBe('auto_confirmed');
    expect(await dedupeRows()).toBe(2);
  });

  it('MISMATCH: one piastre short, a wrong receiving handle, a reference held elsewhere and a reused image are NOT confirmed (reason recorded, no ledger row)', async () => {
    const before = await ledgerRows(m.storeId);
    const short = await seedClaim(m.storeId, expectedMinor, { amountMinor: expectedMinor - 1 });
    const wrongHandle = await seedClaim(m.storeId, expectedMinor, { handle: 'someone@else' });
    // a reference another product (Ebda Chat) already holds in the shared dedupe index
    const heldElsewhere = String(300000000000 + ++seq);
    await e.INSTAPAY_DEDUPE_DB.prepare(
      "INSERT INTO instapay_dedupe (kind, key, product, owner_id, payment_id, state, created_at) VALUES ('ref', ?1, 'chat', 'other-owner', 'other-payment', 'held', ?2)"
    )
      .bind(heldElsewhere, Date.now())
      .run();
    const reusedRef = await seedClaim(m.storeId, expectedMinor, { reference: heldElsewhere });
    // the SAME image (hash) as the payment confirmed above, with a different reference
    const reusedImage = await seedClaim(m.storeId, expectedMinor, { sha: confirmedClaim.sha });
    const cases: Array<[typeof short, string]> = [
      [short, 'AMOUNT_MISMATCH'],
      [wrongHandle, 'WRONG_HANDLE'],
      [reusedRef, 'DUPLICATE_REFERENCE'],
      [reusedImage, 'DUPLICATE_IMAGE'],
    ];
    for (const [c, reason] of cases) {
      const out = await decide(m.storeId, c.claimId);
      expect(out.status, JSON.stringify(out)).toBe('complete');
      const row = (await decisionOf(c.claimId))!;
      expect(row.state, `${reason}: ${row.reasons}`).toBe('needs_human');
      expect(JSON.parse(row.reasons), reason).toContain(reason);
      expect(
        (
          await one<{ status: string }>(
            'SELECT status FROM manual_payment_claims WHERE id = ?1',
            c.claimId
          )
        ).status
      ).toBe('pending');
    }
    expect(await ledgerRows(m.storeId)).toBe(before);
  });

  describe('the brain signed not-received tap', () => {
    const tap = async (
      over: {
        id?: string;
        sig?: string;
        ts?: number;
        ip?: string;
        direction?: 'notify' | 'revert';
      } = {}
    ) => {
      const body = JSON.stringify({
        id: over.id ?? '',
        actor: 'telegram-owner',
        tappedAt: Date.now(),
      });
      const ts = over.ts ?? Date.now();
      const sig = over.sig ?? (await signBridge(SECRET, body, ts, over.direction ?? 'revert'));
      return e.API.fetch('https://api.ebda.app/internal/instapay/auto-confirm/not-received', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Bridge-Ts': String(ts),
          'X-Bridge-Sig': sig,
          'cf-connecting-ip': over.ip ?? '198.51.100.7',
        },
        body,
      });
    };

    it('a bad or wrong-direction signature is 401 and writes nothing', async () => {
      const id = (await decisionOf(confirmedClaim.claimId))!.id;
      const before = await ledgerRows(m.storeId);
      const bad = await tap({ id, sig: 'f'.repeat(64) });
      expect(bad.status).toBe(401);
      const wrongDir = await tap({ id, direction: 'notify' });
      expect(wrongDir.status).toBe(401);
      expect((await decisionOf(confirmedClaim.claimId))!.state).toBe('auto_confirmed');
      expect(await ledgerRows(m.storeId)).toBe(before);
    });

    it('a valid tap reverts ONCE; the replay is already_reverted and nothing is reverted twice', async () => {
      const id = (await decisionOf(confirmedClaim.claimId))!.id;
      const first = await tap({ id });
      expect(first.status, await first.clone().text()).toBe(200);
      expect(((await first.json()) as { result: string }).result).toBe('reverted');
      expect((await decisionOf(confirmedClaim.claimId))!.state).toBe('reverted');
      const again = await tap({ id });
      expect(again.status).toBe(200);
      expect(((await again.json()) as { result: string }).result).toBe('already_reverted');
      const reverts = await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM instapay_auto_confirmations WHERE claim_id = ?1 AND state = 'reverted'",
        confirmedClaim.claimId
      );
      expect(reverts.n).toBe(1);
    });

    it('the flood guard holds: past the per-IP ceiling the answer is 429', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 30; i++) {
        const r = await tap({ id: uuid(), sig: 'f'.repeat(64), ip: '198.51.100.99' });
        statuses.push(r.status);
      }
      expect(statuses.slice(0, 5).every(s => s === 401)).toBe(true);
      expect(statuses).toContain(429);
    });
  });
});
