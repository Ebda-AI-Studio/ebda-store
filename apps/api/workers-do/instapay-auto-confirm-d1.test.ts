import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { DEDUPE_SCHEMA_SQL, DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';

// The edges that leave the process (the brain, e-mail, the bell, Telegram) are stood in for. Every claim, ledger, decision and dedupe
// read and write below is the real service on the real platform D1 and the real dedupe D1.
const alerts = vi.hoisted(() => ({ sent: [] as Array<{ title: string }> }));
vi.mock('../src/services/alerts.service', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendAlert: async (o: { title: string }) => {
    alerts.sent.push(o);
    return 'sent';
  },
}));
vi.mock('../src/services/billing/instapay-notify-brain', () => ({ notifyBrain: async () => true }));
vi.mock('../src/services/billing/billing-notify', async importOriginal => {
  const real = await importOriginal<typeof import('../src/services/billing/billing-notify')>();
  // these two carry the store's access after a payment or a plan change; every other effect only tells somebody something
  const acts = new Set(['payment_recorded', 'plan_changed']);
  return {
    ...real,
    runBillingEffects: async (effects: Parameters<typeof real.runBillingEffects>[0]) =>
      real.runBillingEffects(effects.filter(x => acts.has(x.kind))),
    deliverBillingEffect: async () => true,
  };
});

import {
  decideAndActivate,
  revertAutoConfirmed,
  sweepStuckAutoConfirmations,
} from '../src/services/billing/instapay-auto-confirm.service';
import { getAutoMode, setAutoMode } from '../src/services/billing/instapay-auto-settings';
import {
  instapayDetails,
  listClaimsForAdmin,
  recordManualPayment,
  recordManualRefund,
  rejectClaim,
  suspendForBilling,
} from '../src/services/billing/account.service';
import { getSubscriptionBillingState } from '../src/services/billing/subscription-billing.service';
import { withStore } from '@ebda/database';

// InstaPay auto-confirm on workerd + the REAL platform D1 and the REAL dedupe D1 (Rule M11; the node twin is
// tests/unit/instapay-auto-confirm.test.ts). The races cannot be timed on a real database, so each interleave is made exact: the D1
// binding the service writes through is wrapped, and an armed hook runs (once) just BEFORE the first matching statement. Covers the
// claim take lost to a person (confirmed vs only taken), the crashes before and after the ledger commit, a person's duplicate payment
// and the fail-closed readiness refusals.
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  INSTAPAY_DEDUPE_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: { idFromName(n: string): unknown; get(id: unknown): unknown };
};
const HANDLE = 'ebda@instapay';
let seq = 0;
const next = () => ++seq;

/** `skip` = let that many matching statements through first (the Nth statement is the one hooked); `failWith` makes it throw instead */
type Hook = {
  re: RegExp;
  run?: () => Promise<void> | void;
  failWith?: string;
  skip?: number;
  times?: number;
  next?: Hook; // armed once this one has fired (for the last time)
};
let armed: Hook | null = null;
async function fire(hook: Hook) {
  if (armed !== hook) return;
  if (hook.skip) {
    hook.skip--;
    return;
  }
  // `times` failures (default once): the service retries a failed activation ONCE, so a crash that outlives the retry needs 2
  if (hook.failWith && (hook.times ?? 1) > 1) hook.times = (hook.times ?? 1) - 1;
  else armed = hook.next ?? null;
  if (hook.failWith) throw new Error(hook.failWith);
  await hook.run?.();
}
// a bound statement that went through `batch` never calls run/all/first: remember which hook a wrapped one carries, and its real twin
const wrapped = new WeakMap<object, { real: D1PreparedStatement; hook: Hook }>();

/** the same database, except an armed hook runs once before the matching statement, whether it runs alone or inside a batch */
const hooked = new Proxy(e.PLATFORM_DB, {
  get(target, prop) {
    if (prop === 'batch')
      return async (stmts: D1PreparedStatement[]) => {
        for (const s of stmts) {
          const w = wrapped.get(s);
          if (w) await fire(w.hook);
        }
        return target.batch(stmts.map(s => wrapped.get(s)?.real ?? s));
      };
    if (prop !== 'prepare') {
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    }
    return (sql: string) => {
      const stmt = target.prepare(sql);
      if (!armed || !armed.re.test(sql)) return stmt;
      const hook = armed;
      return new Proxy(stmt, {
        get(s, p) {
          const v = Reflect.get(s, p, s);
          if (p !== 'bind') return typeof v === 'function' ? v.bind(s) : v;
          return (...a: unknown[]) => {
            const bound = (v as (...x: unknown[]) => D1PreparedStatement).apply(s, a);
            const proxy = new Proxy(bound, {
              get(b, q) {
                const bv = Reflect.get(b, q, b);
                if (q === 'run' || q === 'all' || q === 'first')
                  return async (...x: unknown[]) => {
                    await fire(hook);
                    return (bv as (...y: unknown[]) => Promise<unknown>).apply(b, x);
                  };
                return typeof bv === 'function' ? bv.bind(b) : bv;
              },
            });
            wrapped.set(proxy, { real: bound, hook });
            return proxy;
          };
        },
      });
    };
  },
}) as D1Database;
const useHooked = () =>
  setCfBindings({ ...(e as object), PLATFORM_DB: hooked } as unknown as CfBindings);
const useReal = () => setCfBindings(e as unknown as CfBindings);

const one = async <T>(sql: string, ...p: unknown[]) =>
  (await e.PLATFORM_DB.prepare(sql)
    .bind(...p)
    .first()) as T;
const run = (sql: string, ...p: unknown[]) =>
  e.PLATFORM_DB.prepare(sql)
    .bind(...p)
    .run();
const dedupeRows = async () =>
  (
    (await e.INSTAPAY_DEDUPE_DB.prepare('SELECT COUNT(*) AS n FROM instapay_dedupe').first()) as {
      n: number;
    }
  ).n;
const ledgerRows = async (storeId: string) =>
  (
    await one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM billing_events WHERE store_id = ?1 AND type = 'manual_payment'",
      storeId
    )
  ).n;
const claimRow = (id: string) =>
  one<{ status: string; reviewed_by: string | null; billing_event_id: string | null }>(
    'SELECT status, reviewed_by, billing_event_id FROM manual_payment_claims WHERE id = ?1',
    id
  );
const decisionRow = (claimId: string) =>
  one<{ state: string; reasons: string; billing_event_id: string | null }>(
    'SELECT state, reasons, billing_event_id FROM instapay_auto_confirmations WHERE claim_id = ?1',
    claimId
  );

async function store(ownerOf?: string) {
  const id = crypto.randomUUID();
  const owner = ownerOf ?? `owner-${next()}`;
  await run(
    "INSERT INTO stores (id, name, slug, owner_id, plan, storage_backend) VALUES (?1, ?1, ?1, ?2, 'starter', 'do')",
    id,
    owner
  );
  // the StoreDO's profile: a payment's plan write copies the tier into it (a DO store with no profile refuses: STORE_PROFILE_MISSING)
  const { encodeRpc } = await import('@ebda-src/repo');
  const boot = await (
    e.STORE_DO.get(e.STORE_DO.idFromName(id)) as unknown as {
      bootstrapStore(storeId: string, input: string): Promise<{ ok: boolean }>;
    }
  ).bootstrapStore(
    id,
    encodeRpc({
      identity: { name: id, slug: id, ownerId: owner },
      fields: {
        name: id,
        slug: id,
        ownerId: owner,
        status: 'active',
        plan: 'starter',
        settings: { currency: 'EGP' },
        theme: {},
        layoutSettings: {},
        domainStatus: 'active',
      },
      vat: { id: crypto.randomUUID(), name: 'VAT', nameAr: 'ضريبة', rate: 1400 },
      cod: { id: crypto.randomUUID(), name: 'COD', nameAr: 'الدفع', currency: 'EGP' },
    })
  );
  expect(boot.ok).toBe(true);
  await run(
    "INSERT INTO store_subscriptions (id, store_id, plan_code, status) VALUES (?1, ?2, 'growth', 'trialing')",
    crypto.randomUUID(),
    id
  );
  return id;
}

let expectedMinor = 0;
async function seedClaim(storeId: string, over: { reference?: string; sha?: string } = {}) {
  const claimId = crypto.randomUUID();
  const receiptId = crypto.randomUUID();
  const reference = over.reference ?? String(400_000_000_000 + next() * 7919);
  const sha = over.sha ?? receiptId.replace(/-/g, '') + crypto.randomUUID().replace(/-/g, ''); // 64 hex: the dedupe index refuses anything else
  const read = {
    extract: {
      amountMinor: expectedMinor,
      recipientHandle: HANDLE,
      transferredAt: Date.now() - 3_600_000,
      reference,
    },
    flags: { looksEdited: false, suspiciousText: false, confidence: 0.95 },
  };
  await run(
    "INSERT INTO manual_payment_claims (id, store_id, plan_code, billing_interval, amount_minor, method, payment_reference, payer_reference, status, created_at) VALUES (?1, ?2, 'growth', 'monthly', ?3, 'instapay', ?4, ?5, 'pending', ?6)",
    claimId,
    storeId,
    expectedMinor,
    `EBD-${receiptId.slice(-6)}`,
    reference,
    Date.now() - 1000
  );
  await run(
    "INSERT INTO instapay_receipts (id, store_id, kind, claim_id, storage_key, mime_type, size_bytes, sha256, extraction_status, extracted, status, reference, reference_key) VALUES (?1, ?2, 'subscription', ?3, 'k', 'image/png', 10, ?4, 'done', ?5, 'submitted', ?6, ?6)",
    receiptId,
    storeId,
    claimId,
    sha,
    JSON.stringify({ auto: { read, at: 'x' } }),
    reference
  );
  return { claimId, receiptId, reference, sha };
}

const decide = (storeId: string, claimId: string) => decideAndActivate({ storeId, claimId });

describe('InstaPay auto-confirm: the claim take, crashes and readiness (platform D1 + dedupe D1)', () => {
  beforeAll(async () => {
    process.env.EBDA_INSTAPAY_HANDLE = HANDLE;
    process.env.INSTAPAY_BRIDGE_SECRET = 'workers-do-bridge-secret-0123456789';
    process.env.BRAIN_BRIDGE_URL = 'https://brain.invalid/api/instapay/notify';
    useReal();
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const stmt of DEDUPE_SCHEMA_SQL.split(';').filter(x => x.trim()))
      await e.INSTAPAY_DEDUPE_DB.prepare(stmt).run();
    for (const p of DEFAULT_PLAN_SEEDS)
      await run(
        'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)',
        `plan-${p.code}`,
        p.code,
        p.nameEn,
        p.nameAr,
        p.featureTier,
        JSON.stringify(p.limits),
        p.priceMonthlyMinor,
        p.priceYearlyMinor
      );
    for (const fam of ['billing', 'payments', 'platform'])
      await run(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')',
        `c-${fam}`,
        `platform_cutover.${fam}`
      );
    await setAutoMode('live', 'workers-do', 'live for the test');
    // the quoted charge through the one VAT seam: read it from a decision on a probe claim (it waits: the amount is deliberately wrong)
    const s = await store();
    expectedMinor = 1;
    const probe = await seedClaim(s);
    await decide(s, probe.claimId);
    expectedMinor = (
      await one<{ expected_amount_minor: number }>(
        'SELECT expected_amount_minor FROM instapay_auto_confirmations WHERE claim_id = ?1',
        probe.claimId
      )
    ).expected_amount_minor;
    expect(expectedMinor).toBeGreaterThan(1);
  });

  beforeEach(() => {
    armed = null;
    alerts.sent.length = 0;
    useReal();
    process.env.EBDA_INSTAPAY_HANDLE = HANDLE;
    process.env.INSTAPAY_BRIDGE_SECRET = 'workers-do-bridge-secret-0123456789';
    process.env.BRAIN_BRIDGE_URL = 'https://brain.invalid/api/instapay/notify';
  });

  it('a higher plan inside a paid period: screen, queue and automatic confirmation read the same difference and period', async () => {
    const full = expectedMinor;
    const upgrading = async () => {
      const s = await store();
      // an hour past the middle: the claim is dated a second back, and a started day counts, so exactly 15 days would be 16 for it
      const middle = Date.now() - 3_600_000;
      const [from, to] = [middle - 15 * 86_400_000, middle + 15 * 86_400_000];
      await run(
        "UPDATE store_subscriptions SET plan_code = 'basic', status = 'active', billing_interval = 'monthly', current_period_start = ?2, current_period_end = ?3, pending_plan_code = 'growth', payment_reference = ?4 WHERE store_id = ?1",
        s,
        from,
        to,
        `EBD-UP${next()}`
      );
      await run(
        "INSERT INTO billing_events (id, store_id, type, plan_code, billing_interval, for_period_end, amount_minor, provider, idempotency_key, status, created_at, updated_at) VALUES (?1, ?2, 'manual_payment', 'basic', 'monthly', ?3, 99999999, 'manual', ?1, 'succeeded', ?4, ?4)",
        crypto.randomUUID(),
        s,
        to,
        from
      );
      return { s, to };
    };
    const { s, to } = await upgrading();
    const quoted = (await instapayDetails(s))!.amountMinor!;
    expect(quoted).toBeGreaterThan(1);
    expect(quoted).toBeLessThan(full);
    expect((await getSubscriptionBillingState(s)).instapay.amountMinor).toBe(quoted);
    try {
      // one piastre too little or too much waits for a person (PLAN-UPGRADE-EXACT-1663-1222)
      for (const off of [-1, 1]) {
        expectedMinor = quoted + off;
        const other = await upgrading();
        const wrong = await seedClaim(other.s);
        const decided = await decide(other.s, wrong.claimId);
        expect(decided.state).not.toBe('auto_confirmed');
        expect(decided.reasons).toContain('AMOUNT_MISMATCH');
      }

      expectedMinor = quoted;
      const c = await seedClaim(s);
      const queued = (await listClaimsForAdmin('pending')).find(x => x.id === c.claimId)!;
      expect(new Date(queued.suggestedPeriodEnd!).getTime()).toBe(to);
      expect((await decide(s, c.claimId)).state).toBe('auto_confirmed');

      // the same receipt a second time, for another store: the right amount does not help it
      const again = await upgrading();
      const reused = await seedClaim(again.s, { sha: c.sha });
      const second = await decide(again.s, reused.claimId);
      expect(second.state).not.toBe('auto_confirmed');
      expect(second.reasons).toContain('DUPLICATE_IMAGE');

      // an older quote: sent before this period began, so today's difference is not what it was quoted
      const late = await upgrading();
      const stale = await seedClaim(late.s);
      await run(
        'UPDATE manual_payment_claims SET created_at = ?2 WHERE id = ?1',
        stale.claimId,
        Date.now() - 16 * 86_400_000
      );
      const old = await decide(late.s, stale.claimId);
      expect(old.state).not.toBe('auto_confirmed');
      expect(old.reasons).toContain('AMOUNT_MISMATCH');

      // the plan is assigned without money while the claim waits: the difference it paid no longer buys anything
      const moved = await upgrading();
      const waiting = await seedClaim(moved.s);
      await run(
        "UPDATE store_subscriptions SET plan_code = 'growth', updated_at = ?2 WHERE store_id = ?1",
        moved.s,
        Date.now() + 1000
      );
      const after = await decide(moved.s, waiting.claimId);
      expect(after.state).not.toBe('auto_confirmed');
      expect(after.reasons).toContain('AMOUNT_MISMATCH');
    } finally {
      expectedMinor = full;
    }
  });

  it('control: a matching receipt confirms ONCE (one ledger row, the claim confirmed, the plan active)', async () => {
    const s = await store();
    const c = await seedClaim(s);
    const out = await decide(s, c.claimId);
    expect(out.state).toBe('auto_confirmed');
    expect(await ledgerRows(s)).toBe(1);
    expect((await claimRow(c.claimId)).status).toBe('confirmed');
    expect(
      (
        await one<{ status: string }>(
          'SELECT status FROM store_subscriptions WHERE store_id = ?1',
          s
        )
      ).status
    ).toBe('active');
  });

  it('auto loses the take because a person CONFIRMED in the gap: nothing activates, the dedupe hold is KEPT and the same image cannot pay again on another store', async () => {
    const s = await store();
    const c = await seedClaim(s);
    const holdsBefore = await dedupeRows();
    useHooked();
    armed = {
      re: /^\s*UPDATE\s+"?manual_payment_claims"?\s+SET/i,
      run: async () => {
        await run(
          "UPDATE manual_payment_claims SET status = 'confirmed', reviewed_by = 'a-person' WHERE id = ?1",
          c.claimId
        );
      },
    };
    const out = await decide(s, c.claimId);
    expect(armed).toBeNull(); // the hook really ran, once, before the take
    expect(out.state).toBe('needs_human');
    expect(await ledgerRows(s)).toBe(0);
    expect(await claimRow(c.claimId)).toMatchObject({
      status: 'confirmed',
      reviewed_by: 'a-person',
    });
    expect(await dedupeRows()).toBe(holdsBefore + 2); // a confirmed payment keeps its receipt unreusable
    // ...and that is the point: the hold on the reference AND the image is still there, so the SAME image cannot pay again on ANOTHER
    // store (the receipts table already refuses the same reference twice, so the second store files its own reference)
    const held = (await e.INSTAPAY_DEDUPE_DB.prepare(
      "SELECT kind FROM instapay_dedupe WHERE (kind = 'ref' AND key = ?1) OR (kind = 'img' AND key = ?2) ORDER BY kind"
    )
      .bind(c.reference, c.sha)
      .all()) as { results: Array<{ kind: string }> };
    expect(held.results.map(r => r.kind)).toEqual(['img', 'ref']);
    const other = await store();
    const again = await seedClaim(other, { sha: c.sha });
    const second = await decide(other, again.claimId);
    expect(second.state).toBe('needs_human');
    expect(JSON.parse((await decisionRow(again.claimId)).reasons)).toContain('DUPLICATE_IMAGE');
    expect(await ledgerRows(other)).toBe(0);
  });

  it('auto loses the take to a person who only REJECTED or is reviewing it (still pending): nothing activates and the hold is RELEASED', async () => {
    const s = await store();
    const c = await seedClaim(s);
    const holdsBefore = await dedupeRows();
    useHooked();
    armed = {
      re: /^\s*UPDATE\s+"?manual_payment_claims"?\s+SET/i,
      run: async () => {
        await run(
          "UPDATE manual_payment_claims SET reviewed_by = 'a-person' WHERE id = ?1",
          c.claimId
        );
      },
    };
    const out = await decide(s, c.claimId);
    expect(armed).toBeNull();
    expect(out.state).toBe('needs_human');
    expect(await ledgerRows(s)).toBe(0);
    expect(await claimRow(c.claimId)).toMatchObject({ status: 'pending', reviewed_by: 'a-person' });
    expect(await dedupeRows()).toBe(holdsBefore);
  });

  /** the state a process death leaves: the decision row stuck, the claim taken by the system */
  const crashState = async (claimId: string) => {
    await run(
      "UPDATE manual_payment_claims SET status = 'pending', reviewed_by = 'system:auto-confirm', billing_event_id = NULL WHERE id = ?1",
      claimId
    );
    await run(
      "UPDATE instapay_auto_confirmations SET state = 'pending_decision', billing_event_id = NULL, confirmed_at = NULL, created_at = ?2 WHERE claim_id = ?1",
      claimId,
      Date.now() - 20 * 60_000
    );
  };

  it('CRASH after the ledger commit, before the claim confirm: the sweep reads "paid" from the LEDGER row, confirms the claim, the row reaches the digest', async () => {
    const s = await store();
    const c = await seedClaim(s);
    const done = await decide(s, c.claimId);
    expect(done.state).toBe('auto_confirmed');
    await crashState(c.claimId); // the ledger row and the active plan stay; the confirm "never happened"
    await sweepStuckAutoConfirmations(Date.now());
    expect((await claimRow(c.claimId)).status).toBe('confirmed');
    const row = await decisionRow(c.claimId);
    expect(row.state).toBe('auto_confirmed');
    expect(row.billing_event_id).toBe(done.billingEventId);
    expect(await ledgerRows(s)).toBe(1);
  });

  it('the binding fails AT the claim confirm after the ledger commit: the row is auto_confirmed (digest, revert), the claim is finished as CONFIRMED from the ledger (never handed back), a P1 is raised', async () => {
    const s = await store();
    const c = await seedClaim(s);
    useHooked();
    // the claim CONFIRM (the ORM's `UPDATE "manual_payment_claims" AS t0 SET "status" ...`, not the raw take): fail it, and its retry too
    armed = {
      re: /^\s*UPDATE\s+"manual_payment_claims"\s+AS\s+\w+\s+SET\s+"status"/i,
      failWith: 'binding down',
      times: 2,
    };
    const out = await decide(s, c.claimId);
    expect(out.state).toBe('auto_confirmed');
    expect(await ledgerRows(s)).toBe(1);
    const claim = await claimRow(c.claimId);
    expect(claim).toMatchObject({ status: 'confirmed', reviewed_by: 'system:auto-confirm' });
    expect(claim.billing_event_id).toBeTruthy(); // the ledger row the claim now points at
    expect(alerts.sent.map(a => a.title).join()).toMatch(
      /payment recorded but the activation did not finish/
    );
    // and a person can no longer reject it
    await expect(
      rejectClaim({ storeId: s, claimId: c.claimId, note: 'not received', actorId: 'admin-2' })
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('a claim whose payment is RECORDED but that looks pending (given back): a reject is refused 409 PAYMENT_ALREADY_RECORDED and changes nothing', async () => {
    const s = await store();
    const c = await seedClaim(s);
    const done = await decide(s, c.claimId);
    expect(done.state).toBe('auto_confirmed');
    // the shape a give-back after a recorded payment leaves: pending, nobody holding it, the ledger row standing
    await run(
      "UPDATE manual_payment_claims SET status = 'pending', reviewed_by = NULL, billing_event_id = NULL WHERE id = ?1",
      c.claimId
    );
    await expect(
      rejectClaim({ storeId: s, claimId: c.claimId, note: 'not received', actorId: 'admin-2' })
    ).rejects.toMatchObject({ statusCode: 409, code: 'PAYMENT_ALREADY_RECORDED' });
    expect(await claimRow(c.claimId)).toMatchObject({ status: 'pending', reviewed_by: null });
    expect(await ledgerRows(s)).toBe(1);
  });

  it('a VOIDED payment does not block a reject: a new claim that reuses the freed reference is rejectable (only a payment that stands blocks it)', async () => {
    const s = await store();
    const c = await seedClaim(s);
    const done = await decide(s, c.claimId);
    expect(done.state).toBe('auto_confirmed');
    // the payment is voided (its ledger row keeps the base key for ever, status refunded) and its claim frees the reference
    await run(
      "UPDATE billing_events SET status = 'refunded' WHERE store_id = ?1 AND type = 'manual_payment'",
      s
    );
    await run(
      'UPDATE manual_payment_claims SET payer_reference = ?2 WHERE id = ?1',
      c.claimId,
      `${c.reference}#voided-${c.claimId.slice(0, 8)}`
    );
    // the merchant files a NEW claim with the same reference
    const newClaimId = crypto.randomUUID();
    await run(
      "INSERT INTO manual_payment_claims (id, store_id, plan_code, billing_interval, amount_minor, method, payment_reference, payer_reference, status, created_at) VALUES (?1, ?2, 'growth', 'monthly', ?3, 'instapay', ?4, ?5, 'pending', ?6)",
      newClaimId,
      s,
      expectedMinor,
      `EBD-${newClaimId.slice(-6)}`,
      c.reference,
      Date.now()
    );
    await rejectClaim({
      storeId: s,
      claimId: newClaimId,
      note: 'not received',
      actorId: 'admin-2',
    });
    expect((await claimRow(newClaimId)).status).toBe('rejected');
  });

  it('a re-read of the claim that FAILS after a lost take keeps the dedupe hold (unknown is not "not confirmed")', async () => {
    const s = await store();
    const c = await seedClaim(s);
    const holdsBefore = await dedupeRows();
    useHooked();
    armed = {
      re: /^\s*UPDATE\s+"?manual_payment_claims"?\s+SET/i,
      run: async () => {
        await run(
          "UPDATE manual_payment_claims SET reviewed_by = 'a-person' WHERE id = ?1",
          c.claimId
        );
      },
      // the very next read of a claim is the re-read: make it fail
      next: { re: /^\s*SELECT\b.*FROM\s+"manual_payment_claims"/is, failWith: 'read down' },
    };
    const out = await decide(s, c.claimId);
    expect(armed).toBeNull(); // both the take hook and the failing re-read fired
    expect(out.state).toBe('needs_human');
    expect(await ledgerRows(s)).toBe(0);
    expect(await dedupeRows()).toBe(holdsBefore + 2); // KEPT
  });

  it('the give-back is ONE guarded update: a person who confirms the claim between the failure and the give-back keeps their reviewer', async () => {
    const s = await store();
    const c = await seedClaim(s);
    useHooked();
    armed = {
      re: /INSERT INTO "?billing_events"?/i,
      failWith: 'binding down',
      times: 2,
      // the give-back is the next raw UPDATE of the claim: a person confirms just before it
      next: {
        re: /^\s*UPDATE\s+"?manual_payment_claims"?\s+SET\s+reviewed_by/i,
        run: async () => {
          await run(
            "UPDATE manual_payment_claims SET status = 'confirmed', reviewed_by = 'a-person' WHERE id = ?1",
            c.claimId
          );
        },
      },
    };
    const out = await decide(s, c.claimId);
    expect(armed).toBeNull(); // the person's confirm really landed before the give-back
    expect(out.state).toBe('failed');
    expect(await claimRow(c.claimId)).toMatchObject({
      status: 'confirmed',
      reviewed_by: 'a-person',
    });
  });

  it('CRASH before the ledger commit: the sweep hands the claim BACK and the row waits for a person', async () => {
    const s = await store();
    const c = await seedClaim(s);
    useHooked();
    armed = {
      re: /INSERT INTO "?billing_events"?/i,
      run: () => undefined,
      failWith: 'binding down',
      times: 2,
    };
    const out = await decide(s, c.claimId);
    expect(out.state).toBe('failed');
    expect(await ledgerRows(s)).toBe(0);
    useReal();
    await crashState(c.claimId);
    await sweepStuckAutoConfirmations(Date.now());
    expect(await claimRow(c.claimId)).toMatchObject({ status: 'pending', reviewed_by: null });
    expect((await decisionRow(c.claimId)).state).toBe('needs_human');
    // it carries an explicit reason, so the reminder digest does not treat it as a quiet switch outcome
    expect(JSON.parse((await decisionRow(c.claimId)).reasons)).toEqual(['AUTO_RUN_INTERRUPTED']);
  });

  it('a payment a PERSON recorded under the same reference: the replay is a duplicate, the claim is handed back and nothing else is written', async () => {
    const s = await store();
    const c = await seedClaim(s);
    await recordManualPayment({
      storeId: s,
      planCode: 'growth',
      interval: 'monthly',
      amountMinor: expectedMinor,
      method: 'instapay',
      reference: c.reference,
      paidAt: new Date(),
      actorId: 'human-1',
      claimId: c.claimId,
      now: new Date(),
    });
    // voided and reopened: the ledger key is still there; the subscription has moved on, so the replay does not repeat the claim half
    await run(
      "UPDATE manual_payment_claims SET status = 'pending', reviewed_by = NULL, billing_event_id = NULL WHERE id = ?1",
      c.claimId
    );
    await run("UPDATE store_subscriptions SET status = 'past_due' WHERE store_id = ?1", s);
    const out = await decide(s, c.claimId);
    expect(out.state).toBe('needs_human');
    expect(await ledgerRows(s)).toBe(1); // only the person's row
    expect(await claimRow(c.claimId)).toMatchObject({ status: 'pending', reviewed_by: null });
  });

  it("a PERSON's payment recorded in D1 whose Postgres half then fails keeps the global dedupe hold (the reference was used), and the retry finishes it", async () => {
    const s = await store();
    const c = await seedClaim(s);
    const holdsBefore = await dedupeRows();
    useHooked();
    armed = {
      re: /^\s*UPDATE\s+"manual_payment_claims"\s+AS\s+\w+\s+SET\s+"status"/i,
      failWith: 'pg half down',
    };
    const pay = () =>
      recordManualPayment({
        storeId: s,
        planCode: 'growth',
        interval: 'monthly',
        amountMinor: expectedMinor,
        method: 'instapay',
        reference: c.reference,
        paidAt: new Date(),
        actorId: 'human-1',
        claimId: c.claimId,
        now: new Date(),
      });
    await expect(pay()).rejects.toThrow('pg half down');
    expect(armed).toBeNull();
    expect(await ledgerRows(s)).toBe(1); // D1 holds the payment
    expect(await dedupeRows()).toBe(holdsBefore + 2); // ...so its reference and image stay held
    await pay(); // the idempotent retry is not refused as RECEIPT_USED_ELSEWHERE
    expect(await ledgerRows(s)).toBe(1);
    expect((await claimRow(c.claimId)).status).toBe('confirmed');
  });

  it("a super-admin VOID without keepReference frees the voided receipt's held dedupe entries (the void-then-re-record flow with the index bound)", async () => {
    const s = await store();
    const c = await seedClaim(s);
    const holdsBefore = await dedupeRows();
    const done = await decide(s, c.claimId);
    expect(done.state).toBe('auto_confirmed');
    expect(await dedupeRows()).toBe(holdsBefore + 2);
    await recordManualRefund({
      eventId: done.billingEventId as string,
      kind: 'void',
      refundedAt: new Date(),
      note: 'recorded for the wrong store',
      actorId: 'admin-2',
    });
    expect(await dedupeRows()).toBe(holdsBefore); // freed: the right store can record this transfer
  });

  it('auto-confirm -> void -> refile: the VOIDED ledger row is never adopted as a new automatic confirmation (the claim waits for a person)', async () => {
    const s = await store();
    const c1 = await seedClaim(s);
    const done = await decide(s, c1.claimId);
    expect(done.state).toBe('auto_confirmed');
    await recordManualRefund({
      eventId: done.billingEventId as string,
      kind: 'void',
      refundedAt: new Date(),
      note: 'wrong store, refile',
      actorId: 'admin-2',
    });
    // the store has a clean payment of a person (so the first-payment cap does not apply), then the merchant refiles the SAME transfer
    // (the void freed the reference): the ledger key is still there, status refunded
    await run(
      "INSERT INTO billing_events (id, store_id, type, amount_minor, provider, idempotency_key, status) VALUES (?1, ?2, 'manual_payment', 5000, 'manual', ?3, 'succeeded')",
      crypto.randomUUID(),
      s,
      `manual:instapay:${crypto.randomUUID()}`
    );
    const c2 = await seedClaim(s, { reference: c1.reference });
    const again = await decide(s, c2.claimId);
    expect(again.state).toBe('needs_human');
    expect(await claimRow(c2.claimId)).toMatchObject({ status: 'pending', reviewed_by: null });
    expect((await decisionRow(c2.claimId)).billing_event_id).toBeNull();
  });

  describe('a store that PAID is never left suspended, on every path that ends with a standing payment', () => {
    const statusOf = (s: string) =>
      withStore(s, tx => tx.store.findUnique({ where: { id: s }, select: { status: true } }));
    const suspended = async (s: string) => {
      expect(await suspendForBilling(s, 'unpaid')).toBe(true);
      expect((await statusOf(s))?.status).toBe('suspended');
    };

    it('the normal path (control)', async () => {
      const s = await store();
      const c = await seedClaim(s);
      await suspended(s);
      expect((await decide(s, c.claimId)).state).toBe('auto_confirmed');
      expect((await statusOf(s))?.status).toBe('active');
    });

    it('a retry that finds the payment recorded (the first activation fails after the ledger commit)', async () => {
      const s = await store();
      const c = await seedClaim(s);
      await suspended(s);
      useHooked();
      armed = {
        re: /^\s*UPDATE\s+"manual_payment_claims"\s+AS\s+\w+\s+SET\s+"status"/i,
        failWith: 'binding down',
      };
      expect((await decide(s, c.claimId)).state).toBe('auto_confirmed');
      expect(armed).toBeNull();
      expect((await statusOf(s))?.status).toBe('active');
    });

    it('the compensation path (the activation and its retry both fail after the ledger commit)', async () => {
      const s = await store();
      const c = await seedClaim(s);
      await suspended(s);
      useHooked();
      armed = {
        re: /^\s*UPDATE\s+"manual_payment_claims"\s+AS\s+\w+\s+SET\s+"status"/i,
        failWith: 'binding down',
        times: 2,
      };
      expect((await decide(s, c.claimId)).state).toBe('auto_confirmed');
      expect((await statusOf(s))?.status).toBe('active');
    });

    it('the stuck sweep that finishes a crashed decision', async () => {
      const s = await store();
      const c = await seedClaim(s);
      expect((await decide(s, c.claimId)).state).toBe('auto_confirmed');
      await crashState(c.claimId);
      await suspended(s); // the crash left the store suspended, the payment recorded
      await sweepStuckAutoConfirmations(Date.now());
      expect((await decisionRow(c.claimId)).state).toBe('auto_confirmed');
      expect((await statusOf(s))?.status).toBe('active');
    });
  });

  it('a void that gives the cheaper plan back also brings the CHILD stores in line (parent + child, reconcileStoreAccess)', async () => {
    const parent = await store();
    await run(
      "UPDATE store_subscriptions SET plan_code = 'basic', status = 'active', billing_interval = 'monthly', current_period_start = ?2, current_period_end = ?3 WHERE store_id = ?1",
      parent,
      Date.now() - 15 * 86_400_000,
      Date.now() + 15 * 86_400_000
    );
    const owner = (
      await one<{ owner_id: string }>('SELECT owner_id FROM stores WHERE id = ?1', parent)
    ).owner_id;
    const child = await store(owner); // a second store of the same owner
    const paid = await recordManualPayment({
      storeId: parent,
      planCode: 'business', // 3 stores: the child is covered while the parent is on it
      interval: 'monthly',
      amountMinor: 99_999_999,
      overrideAmountReason: 'child test',
      method: 'instapay',
      reference: String(600_000_000_000 + next() * 7919),
      paidAt: new Date(),
      actorId: 'admin-2',
      now: new Date(),
    });
    expect(
      (
        await one<{ plan_code: string }>(
          'SELECT plan_code FROM store_subscriptions WHERE store_id = ?1',
          child
        )
      ).plan_code
    ).toBe('business'); // the child mirrors the parent
    expect(
      (
        await withStore(child, tx =>
          tx.store.findUnique({ where: { id: child }, select: { status: true } })
        )
      )?.status
    ).toBe('active');
    await recordManualRefund({
      eventId: paid.billingEventId as string,
      kind: 'void',
      refundedAt: new Date(),
      note: 'recorded in error',
      actorId: 'admin-2',
      keepReference: true,
    });
    expect(
      (
        await one<{ plan_code: string }>(
          'SELECT plan_code FROM store_subscriptions WHERE store_id = ?1',
          parent
        )
      ).plan_code
    ).toBe('basic');
    // the parent is back on a 1-store plan: the child is no longer covered, the allowance suspends it (it stayed active before)
    expect(
      (
        await withStore(child, tx =>
          tx.store.findUnique({ where: { id: child }, select: { status: true } })
        )
      )?.status
    ).toBe('suspended');
  });

  it('a full void gives back the plan the merchant had CHOSEN too (pendingPlanCode / pendingBillingInterval), so the store is billed for the right plan', async () => {
    const s = await store();
    await run(
      "UPDATE store_subscriptions SET plan_code = 'basic', status = 'active', billing_interval = 'monthly', pending_plan_code = 'growth', pending_billing_interval = 'yearly', current_period_start = ?2, current_period_end = ?3 WHERE store_id = ?1",
      s,
      Date.now() - 15 * 86_400_000,
      Date.now() + 15 * 86_400_000
    );
    const paid = await recordManualPayment({
      storeId: s,
      planCode: 'growth',
      interval: 'yearly',
      amountMinor: 99_999_999,
      overrideAmountReason: 'pending test',
      method: 'instapay',
      reference: String(800_000_000_000 + next() * 7919),
      paidAt: new Date(),
      actorId: 'admin-2',
      now: new Date(),
    });
    const mid = await one<{ pending_plan_code: string | null }>(
      'SELECT pending_plan_code FROM store_subscriptions WHERE store_id = ?1',
      s
    );
    expect(mid.pending_plan_code).toBeNull(); // the payment cleared what the merchant had chosen
    await recordManualRefund({
      eventId: paid.billingEventId as string,
      kind: 'void',
      refundedAt: new Date(),
      note: 'recorded in error',
      actorId: 'admin-2',
      keepReference: true,
    });
    const after = await one<{
      plan_code: string;
      billing_interval: string;
      pending_plan_code: string | null;
      pending_billing_interval: string | null;
    }>(
      'SELECT plan_code, billing_interval, pending_plan_code, pending_billing_interval FROM store_subscriptions WHERE store_id = ?1',
      s
    );
    expect(after).toEqual({
      plan_code: 'basic',
      billing_interval: 'monthly',
      pending_plan_code: 'growth',
      pending_billing_interval: 'yearly',
    });
  });

  describe('a full void restores the snapshot ONLY while the subscription still equals what the payment set', () => {
    const upgrade = async (s: string) => {
      const oldEnd = Date.now() + 15 * 86_400_000;
      await run(
        "UPDATE store_subscriptions SET plan_code = 'basic', status = 'active', billing_interval = 'monthly', current_period_start = ?2, current_period_end = ?3 WHERE store_id = ?1",
        s,
        Date.now() - 15 * 86_400_000,
        oldEnd
      );
      return recordManualPayment({
        storeId: s,
        planCode: 'growth',
        interval: 'monthly',
        amountMinor: 99_999_999,
        overrideAmountReason: 'void test',
        method: 'instapay',
        reference: String(900_000_000_000 + next() * 7919),
        paidAt: new Date(),
        actorId: 'admin-2',
        now: new Date(),
      });
    };
    const subRow = (s: string) =>
      one<{
        plan_code: string;
        status: string;
        cancel_at_period_end: number;
        current_period_end: number;
      }>(
        'SELECT plan_code, status, cancel_at_period_end, current_period_end FROM store_subscriptions WHERE store_id = ?1',
        s
      );

    it('a cancellation the merchant made AFTER the payment is never undone (nothing restored, an alert)', async () => {
      const s = await store();
      const paid = await upgrade(s);
      await run('UPDATE store_subscriptions SET cancel_at_period_end = 1 WHERE store_id = ?1', s);
      await recordManualRefund({
        eventId: paid.billingEventId as string,
        kind: 'void',
        refundedAt: new Date(),
        note: 'recorded in error',
        actorId: 'admin-2',
        keepReference: true,
      });
      const after = await subRow(s);
      expect(after.plan_code).toBe('growth'); // not dragged back to 'basic'
      expect(Number(after.cancel_at_period_end)).toBe(1); // the cancellation stands
      expect(alerts.sent.map(a => a.title).join()).toMatch(/left the plan alone/);
    });

    it('an operator\'s explicit "Paid until" (newPeriodEnd) wins: nothing is restored, the store stays active until that date', async () => {
      const s = await store();
      const paid = await upgrade(s);
      const until = Date.now() + 40 * 86_400_000;
      await recordManualRefund({
        eventId: paid.billingEventId as string,
        kind: 'void',
        refundedAt: new Date(),
        note: 'paid until the operator date',
        actorId: 'admin-2',
        keepReference: true,
        newPeriodEnd: new Date(until),
      });
      const after = await subRow(s);
      expect(after.status).toBe('active');
      expect(after.plan_code).toBe('growth'); // the snapshot's plan is NOT put back over the operator's date
      expect(Math.abs(Number(after.current_period_end) - until)).toBeLessThan(1000);
    });
  });

  it('a hand-recorded payment (reference R, no claim) does not block rejecting an UNRELATED claim with the same reference', async () => {
    const s = await store();
    const reference = String(700_000_000_000 + next() * 7919);
    await recordManualPayment({
      storeId: s,
      planCode: 'growth',
      interval: 'monthly',
      amountMinor: expectedMinor,
      method: 'instapay',
      reference,
      paidAt: new Date(),
      actorId: 'admin-2', // a person, no claim
      now: new Date(),
    });
    const c = await seedClaim(s, { reference });
    await rejectClaim({ storeId: s, claimId: c.claimId, note: 'not this one', actorId: 'admin-2' });
    expect((await claimRow(c.claimId)).status).toBe('rejected');
  });

  it('a full void of an INTERVAL-only change (Pro monthly -> Pro yearly) gives the interval back', async () => {
    const s = await store();
    await run(
      "UPDATE store_subscriptions SET plan_code = 'growth', status = 'active', billing_interval = 'monthly', current_period_start = ?2, current_period_end = ?3 WHERE store_id = ?1",
      s,
      Date.now() - 15 * 86_400_000,
      Date.now() + 15 * 86_400_000
    );
    const reference = String(500_000_000_000 + next() * 7919);
    const paid = await recordManualPayment({
      storeId: s,
      planCode: 'growth',
      interval: 'yearly',
      amountMinor: 123_456,
      overrideAmountReason: 'interval test',
      method: 'instapay',
      reference,
      paidAt: new Date(),
      actorId: 'admin-2',
      now: new Date(),
    });
    const mid = await one<{ billing_interval: string }>(
      'SELECT billing_interval FROM store_subscriptions WHERE store_id = ?1',
      s
    );
    expect(mid.billing_interval).toBe('yearly');
    await recordManualRefund({
      eventId: paid.billingEventId as string,
      kind: 'void',
      refundedAt: new Date(),
      note: 'recorded in error',
      actorId: 'admin-2',
      keepReference: true,
    });
    const after = await one<{ plan_code: string; billing_interval: string }>(
      'SELECT plan_code, billing_interval FROM store_subscriptions WHERE store_id = ?1',
      s
    );
    expect(after).toMatchObject({ plan_code: 'growth', billing_interval: 'monthly' });
  });

  it('a "not received" revert of a mid-period UPGRADE gives the cheaper plan and its period end back (the unpaid upgrade is gone)', async () => {
    const s = await store();
    const oldEnd = Date.now() + 15 * 86_400_000;
    await run(
      "UPDATE store_subscriptions SET plan_code = 'basic', status = 'active', billing_interval = 'monthly', current_period_start = ?2, current_period_end = ?3 WHERE store_id = ?1",
      s,
      Date.now() - 15 * 86_400_000,
      oldEnd
    );
    await run("UPDATE stores SET plan = 'starter' WHERE id = ?1", s);
    const c = await seedClaim(s); // a claim for 'growth', dearer than the plan the store is on
    const done = await decide(s, c.claimId);
    expect(done.state).toBe('auto_confirmed');
    const mid = await one<{ plan_code: string }>(
      'SELECT plan_code FROM store_subscriptions WHERE store_id = ?1',
      s
    );
    expect(mid.plan_code).toBe('growth'); // the upgrade is active at once
    await revertAutoConfirmed({ id: done.id as string, actor: 'ahmad', reason: 'not received' });
    const after = await one<{ plan_code: string; status: string; current_period_end: number }>(
      'SELECT plan_code, status, current_period_end FROM store_subscriptions WHERE store_id = ?1',
      s
    );
    expect(after).toMatchObject({ plan_code: 'basic', status: 'active' });
    expect(Math.abs(Number(after.current_period_end) - oldEnd)).toBeLessThan(1000);
    expect((await one<{ plan: string }>('SELECT plan FROM stores WHERE id = ?1', s)).plan).toBe(
      'starter'
    );
  });

  it('a full void never undoes a LATER plan change: the store left the plan this payment bought, so the plan is left alone', async () => {
    const s = await store();
    const oldEnd = Date.now() + 15 * 86_400_000;
    await run(
      "UPDATE store_subscriptions SET plan_code = 'basic', status = 'active', billing_interval = 'monthly', current_period_start = ?2, current_period_end = ?3 WHERE store_id = ?1",
      s,
      Date.now() - 15 * 86_400_000,
      oldEnd
    );
    await run("UPDATE stores SET plan = 'starter' WHERE id = ?1", s);
    const c = await seedClaim(s);
    const done = await decide(s, c.claimId);
    expect(done.state).toBe('auto_confirmed'); // basic -> growth
    // the store then moves on to another plan inside the same paid period
    await run("UPDATE store_subscriptions SET plan_code = 'business' WHERE store_id = ?1", s);
    await recordManualRefund({
      eventId: done.billingEventId as string,
      kind: 'void',
      refundedAt: new Date(),
      note: 'recorded in error',
      actorId: 'admin-2',
      keepReference: true,
    });
    const after = await one<{ plan_code: string }>(
      'SELECT plan_code FROM store_subscriptions WHERE store_id = ?1',
      s
    );
    expect(after.plan_code).toBe('business'); // not dragged back to 'basic'
    expect(alerts.sent.map(a => a.title).join()).toMatch(/left the plan alone/);
  });

  it('an automatic run never confirms a claim against a VOIDED payment (early same-plan renewal, voided without keepReference, refiled)', async () => {
    const s = await store();
    await run(
      "UPDATE store_subscriptions SET plan_code = 'growth', status = 'active', billing_interval = 'monthly', current_period_start = ?2, current_period_end = ?3 WHERE store_id = ?1",
      s,
      Date.now() - 15 * 86_400_000,
      Date.now() + 15 * 86_400_000
    );
    await run(
      "INSERT INTO billing_events (id, store_id, type, amount_minor, provider, idempotency_key, status) VALUES (?1, ?2, 'manual_payment', 5000, 'manual', ?3, 'succeeded')",
      crypto.randomUUID(),
      s,
      `manual:instapay:${crypto.randomUUID()}`
    );
    const c1 = await seedClaim(s);
    const done = await decide(s, c1.claimId);
    expect(done.state).toBe('auto_confirmed'); // an early renewal of the plan the store is on
    await recordManualRefund({
      eventId: done.billingEventId as string,
      kind: 'void',
      refundedAt: new Date(),
      note: 'recorded in error',
      actorId: 'admin-2',
    });
    const c2 = await seedClaim(s, { reference: c1.reference });
    const again = await decide(s, c2.claimId);
    expect(again.state).toBe('needs_human');
    // it waits WITH a reason, so it reaches the digest and the reminders (an empty list reads as a quiet switch outcome)
    expect(JSON.parse((await decisionRow(c2.claimId)).reasons)).toContain('DUPLICATE_REFERENCE');
    expect(await claimRow(c2.claimId)).toMatchObject({ status: 'pending', reviewed_by: null });
    expect(
      (
        await one<{ n: number }>(
          "SELECT COUNT(*) AS n FROM instapay_receipts WHERE claim_id = ?1 AND status = 'approved'",
          c2.claimId
        )
      ).n
    ).toBe(0);
  });

  it('a mistaken "not received" tap burns the receipt, and a super admin can STILL record the real transfer (replacesVoidedEventId, audited)', async () => {
    const s = await store();
    const c = await seedClaim(s);
    const done = await decide(s, c.claimId);
    expect(done.state).toBe('auto_confirmed');
    await revertAutoConfirmed({ id: done.id as string, actor: 'ahmad', reason: 'not received' });
    // the revert burned both entries (kept reference): a plain claim of this receipt is a duplicate
    const burned = (await e.INSTAPAY_DEDUPE_DB.prepare(
      "SELECT COUNT(*) AS n FROM instapay_dedupe WHERE state = 'burned'"
    ).first()) as { n: number };
    expect(burned.n).toBeGreaterThanOrEqual(2);
    // the transfer really arrived: the person re-records it against the voided payment
    await recordManualPayment({
      storeId: s,
      planCode: 'growth',
      interval: 'monthly',
      amountMinor: expectedMinor,
      method: 'instapay',
      reference: c.reference,
      paidAt: new Date(),
      actorId: 'admin-2',
      claimId: c.claimId,
      replacesVoidedEventId: done.billingEventId as string,
      now: new Date(),
    });
    const standing = await one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM billing_events WHERE store_id = ?1 AND type = 'manual_payment' AND status = 'succeeded'",
      s
    );
    expect(standing.n).toBe(1); // the new payment stands, the voided one stays refunded
  });

  it('a FAILED ledger read after an activation error is UNKNOWN: the dedupe hold of a possibly recorded payment is kept, never released', async () => {
    const s = await store();
    const c = await seedClaim(s);
    const holdsBefore = await dedupeRows();
    useHooked();
    armed = {
      // the claim confirm fails (and its retry), so the activation throws AFTER the ledger commit...
      re: /^\s*UPDATE\s+"manual_payment_claims"\s+AS\s+\w+\s+SET\s+"status"/i,
      failWith: 'binding down',
      times: 2,
      // ...and then the compensation's own read of the ledger fails too
      next: { re: /^\s*SELECT[\s\S]*FROM\s+"billing_events"/i, failWith: 'ledger read down' },
    };
    await decide(s, c.claimId);
    expect(armed).toBeNull();
    expect(await ledgerRows(s)).toBe(1);
    expect(await dedupeRows()).toBe(holdsBefore + 2); // kept: unknown is not "no payment"
    expect((await decisionRow(c.claimId)).state).toBe('pending_decision'); // the sweep reads the ledger again; never 'failed'
  });

  it('FAIL CLOSED: going live is refused 409 AUTO_NOT_READY for each missing piece (secret, URL, handle) and the mode stays', async () => {
    await setAutoMode('off', 'workers-do', 'off for the test');
    for (const key of ['INSTAPAY_BRIDGE_SECRET', 'BRAIN_BRIDGE_URL', 'EBDA_INSTAPAY_HANDLE']) {
      const saved = process.env[key];
      delete process.env[key];
      await expect(setAutoMode('live', 'workers-do', 'live for the test')).rejects.toMatchObject({
        statusCode: 409,
        code: 'AUTO_NOT_READY',
      });
      process.env[key] = saved;
    }
    expect(await getAutoMode()).toBe('off');
    // the dedupe binding is the fourth piece
    setCfBindings({ ...(e as object), INSTAPAY_DEDUPE_DB: undefined } as unknown as CfBindings);
    await expect(setAutoMode('live', 'workers-do', 'live for the test')).rejects.toMatchObject({
      code: 'AUTO_NOT_READY',
    });
    useReal();
    await setAutoMode('live', 'workers-do', 'live for the test');
    expect(await getAutoMode()).toBe('live');
  });

  it('FAIL CLOSED at decision time: live without the bridge secret, the brain URL or the handle confirms nothing and alerts', async () => {
    for (const key of ['INSTAPAY_BRIDGE_SECRET', 'BRAIN_BRIDGE_URL', 'EBDA_INSTAPAY_HANDLE']) {
      const saved = process.env[key];
      delete process.env[key];
      alerts.sent.length = 0;
      const s = await store();
      const c = await seedClaim(s);
      const out = await decide(s, c.claimId);
      process.env[key] = saved;
      expect(out.state, key).toBe('needs_human');
      expect(await ledgerRows(s), key).toBe(0);
      expect(alerts.sent.map(a => a.title).join(), key).toMatch(/not configured/);
    }
  });
});
