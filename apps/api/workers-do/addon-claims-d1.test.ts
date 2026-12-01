import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { submitSubscriptionReceipt } from '../src/services/billing/account.service';

// Add-on InstaPay claims on workerd + the REAL platform D1 schema (Rule M11; the node twins are tests/unit/addon-receipt-one-open-claim.test.ts
// and addon-instapay.test.ts, which mock the database). `submitSubscriptionReceipt` runs unmocked: assertPayableStore, the claim count, the
// receipt submit (with its D1 reference claim) and the claim insert all hit D1. This file proves two money WRITES:
//   1. one open claim per add-on: a second submit while one waits is refused 409 and writes NOTHING (no claim, receipt still a draft);
//   2. the claim carries the amount the SERVER passed in as an integer, never the number the payer typed on the receipt form.
// The route layer (the quote that computes the server amount, approve, held resolve, revoke) is workers-test/addon-money-d1.test.ts.
const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };
const NOW = new Date('2027-03-01T10:00:00.000Z');
const SKU_A = 'addon:feature:product-faq';
const SKU_B = 'addon:feature:floating_widget';
let seq = 0;
const next = () => ++seq;

async function store() {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend) VALUES (?1, ?1, ?1, ?2, 'do')"
  )
    .bind(id, `owner-${next()}`)
    .run();
  return id;
}
/** a draft receipt exactly as upload leaves it (the screenshot bytes live in R2, not under test here) */
async function draft(storeId: string) {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    `INSERT INTO instapay_receipts (id, store_id, kind, storage_key, mime_type, size_bytes, sha256)
     VALUES (?1, ?2, 'subscription', ?3, 'image/png', 10, ?4)`
  )
    .bind(id, storeId, `stores/${storeId}/instapay-receipts/${id}.png`, `sha-${id}`)
    .run();
  return id;
}
/** a fresh, valid 12-digit transfer reference every call (a reference pays once, platform-wide) */
const reference = () => String(100_000_000_000 + next() * 7919);
const fields = (amountMinor: number, ref = reference()) => ({
  amountMinor,
  reference: ref,
  transferDate: '2027-03-01',
  transferTime: '11:00',
  payerName: 'Test Payer',
  payerAddress: null,
  payerMobile: null,
  payerBank: null,
  receiverName: null,
  receiverHandle: null,
  receiverMobile: null,
  note: null,
});
const submit = async (
  storeId: string,
  addon: { planCode: string; amountMinor: number },
  typedAmount = addon.amountMinor
) =>
  submitSubscriptionReceipt({
    storeId,
    receiptId: await draft(storeId),
    fields: fields(typedAmount) as never,
    addon,
    now: NOW,
  });
const claims = async (storeId: string, status?: string) =>
  (
    await e.PLATFORM_DB.prepare(
      `SELECT id, plan_code, amount_minor, status, method FROM manual_payment_claims
        WHERE store_id = ?1 AND (?2 IS NULL OR status = ?2) ORDER BY created_at, id`
    )
      .bind(storeId, status ?? null)
      .all<{
        id: string;
        plan_code: string;
        amount_minor: number;
        status: string;
        method: string;
      }>()
  ).results;

describe('add-on InstaPay claims on the platform D1', () => {
  beforeAll(async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  });

  describe('one open claim per add-on (409 ADDON_AWAITING_CONFIRMATION)', () => {
    it('a second submit while a claim for the SAME add-on waits is refused 409 and writes nothing', async () => {
      const s = await store();
      const first = await submit(s, { planCode: SKU_A, amountMinor: 5000 });
      expect(first.claim.status).toBe('pending');
      const second = await draft(s);
      await expect(
        submitSubscriptionReceipt({
          storeId: s,
          receiptId: second,
          fields: fields(5000) as never,
          addon: { planCode: SKU_A, amountMinor: 5000 },
          now: NOW,
        })
      ).rejects.toMatchObject({ statusCode: 409, code: 'ADDON_AWAITING_CONFIRMATION' });
      // refused BEFORE any write: still exactly one claim, the second receipt is untouched (draft, no claim, no reference)
      expect(await claims(s)).toHaveLength(1);
      const r = (await e.PLATFORM_DB.prepare(
        'SELECT status, claim_id, reference_key FROM instapay_receipts WHERE id = ?1'
      )
        .bind(second)
        .first()) as { status: string; claim_id: string | null; reference_key: string | null };
      expect(r).toEqual({ status: 'draft', claim_id: null, reference_key: null });
    });

    it('RACE: N concurrent submits for one add-on file exactly ONE claim; every other is refused 409 and leaves its receipt a draft', async () => {
      const s = await store();
      const N = 6;
      const receipts = await Promise.all(Array.from({ length: N }, () => draft(s)));
      const settled = await Promise.allSettled(
        receipts.map(receiptId =>
          submitSubscriptionReceipt({
            storeId: s,
            receiptId,
            fields: fields(5000) as never,
            addon: { planCode: SKU_A, amountMinor: 5000 },
            now: NOW,
          })
        )
      );
      expect(settled.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      const lost = settled.filter(r => r.status === 'rejected') as PromiseRejectedResult[];
      expect(lost).toHaveLength(N - 1);
      for (const r of lost)
        expect(r.reason).toMatchObject({ statusCode: 409, code: 'ADDON_AWAITING_CONFIRMATION' });
      expect(await claims(s, 'pending')).toHaveLength(1);
      // the losers' receipts are drafts again with no claim and no transfer reference held
      const rows = (
        await e.PLATFORM_DB.prepare(
          `SELECT status, claim_id, reference_key FROM instapay_receipts WHERE store_id = ?1`
        )
          .bind(s)
          .all<{ status: string; claim_id: string | null; reference_key: string | null }>()
      ).results;
      expect(rows.filter(r => r.status === 'draft')).toHaveLength(N - 1);
      expect(
        rows.filter(r => r.status === 'draft').every(r => !r.claim_id && !r.reference_key)
      ).toBe(true);
      expect(rows.filter(r => r.claim_id)).toHaveLength(1);
    });

    it('the guard is per add-on and per store: another add-on, and another store, are not blocked', async () => {
      const s = await store();
      const other = await store();
      await submit(s, { planCode: SKU_A, amountMinor: 5000 });
      await submit(s, { planCode: SKU_B, amountMinor: 9900 });
      await submit(other, { planCode: SKU_A, amountMinor: 5000 });
      expect((await claims(s)).map(c => c.plan_code).sort()).toEqual([SKU_A, SKU_B].sort());
      expect(await claims(other)).toHaveLength(1);
    });

    it('once the waiting claim is closed (rejected) the same add-on can be submitted again', async () => {
      const s = await store();
      const first = await submit(s, { planCode: SKU_A, amountMinor: 5000 });
      await e.PLATFORM_DB.prepare(
        "UPDATE manual_payment_claims SET status = 'rejected' WHERE id = ?1"
      )
        .bind(first.claim.id)
        .run();
      const again = await submit(s, { planCode: SKU_A, amountMinor: 5000 });
      expect(again.claim.status).toBe('pending');
      expect(await claims(s)).toHaveLength(2);
    });
  });

  describe('the claim amount is the server amount, never the payer-typed one', () => {
    it('a payer who types a smaller number still files a claim for the integer server total; the receipt keeps what was typed and is flagged', async () => {
      const s = await store();
      const out = await submit(s, { planCode: SKU_A, amountMinor: 5700 }, 1);
      const [claim] = await claims(s);
      expect(claim!.amount_minor).toBe(5700);
      expect(Number.isInteger(claim!.amount_minor)).toBe(true);
      expect(claim!.method).toBe('instapay');
      const r = (await e.PLATFORM_DB.prepare(
        'SELECT amount_minor, expected_amount_minor, flags FROM instapay_receipts WHERE claim_id = ?1'
      )
        .bind(out.claim.id)
        .first()) as { amount_minor: number; expected_amount_minor: number; flags: string };
      expect(r.amount_minor).toBe(1); // what the payer typed, kept as evidence
      expect(r.expected_amount_minor).toBe(5700); // what the server expects
      expect(JSON.parse(r.flags)).toContain('AMOUNT_MISMATCH'); // the approver is told
    });
  });
});
