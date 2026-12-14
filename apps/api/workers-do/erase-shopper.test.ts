import { describe, expect, it } from 'vitest';
import { env, runInDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// INFRA-CF-1 R6a (Ruling CF-R6A-3) on real workerd, no Postgres. The Postgres function ran in one transaction; the DO runs the
// store-owned half in ONE section. Many concurrent erasures of one shopper (a double submit, a retention-cron retry racing a
// self-service request) must converge: the wallet is written off ONCE, the send cap never shrinks, nothing is half-erased.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer =
  | { ok: true; json: string }
  | { ok: false; code: string; status: number; message?: string };
const op = async (stub: ReturnType<typeof stubFor>, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
const rows = <T>(stub: ReturnType<typeof stubFor>, sql: string, ...b: unknown[]) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...b).toArray() as T[]);

const HOUR = 3_600_000;
async function seeded(store: string) {
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' }); // binds the store
  const now = Date.now();
  const x = (sql: string, ...b: unknown[]) => rows(stub, sql, ...b);
  await x(
    "INSERT INTO orders (id, store_id, customer_id, order_number, subtotal, total, shipping_address, billing_address, customer_notes, buyer_key, created_at, updated_at) VALUES ('o1', ?, 'u1', 'EB-1', 1000, 1500, '{\"phone\":\"+201011111111\"}', '{}', 'note', ?, 1, 1)",
    store,
    'a'.repeat(64)
  );
  await x(
    "INSERT INTO customer_wallets (id, store_id, customer_id, balance, created_at, updated_at) VALUES ('w1', ?, 'u1', 500, 1, 1)",
    store
  );
  await x(
    "INSERT INTO wallet_transactions (id, store_id, wallet_id, customer_id, amount, balance_after, type, idempotency_key, note, created_at) VALUES ('t1', ?, 'w1', 'u1', 500, 500, 'admin_adjust', 'k1', 'goodwill', 1)",
    store
  );
  await x(
    "INSERT INTO campaigns (id, store_id, name, subject, body_html, status, created_at, updated_at) VALUES ('c1', ?, 'c', 's', '<p>x</p>', 'sent', 1, 1), ('c2', ?, 'c', 's', '<p>x</p>', 'sent', 1, 1)",
    store,
    store
  );
  await x(
    "INSERT INTO campaign_recipients (id, campaign_id, store_id, email, locale, status, sent_at, provider_message_id, error) VALUES ('r1', 'c1', ?, 'shop@example.test', 'en', 'sent', ?, 'm1', 'e'), ('r2', 'c2', ?, 'shop@example.test', 'en', 'sent', ?, 'm0', NULL)",
    store,
    now - HOUR,
    store,
    now - 3 * 86_400_000
  );
  await x(
    "INSERT INTO newsletter_subscribers (id, store_id, email, subscribed_at, is_active) VALUES ('n1', ?, 'shop@example.test', 1, 1)",
    store
  );
  return stub;
}
const args = {
  userId: 'u1',
  role: 'customer',
  email: 'Shop@Example.test',
  emailVerified: true,
  phone: '+201011111111',
  smsPhoneKey: '201011111111',
  provenBuyerKey: null,
  actorId: 'system',
  capWindowMs: 86_400_000,
};
const capCount = (stub: ReturnType<typeof stubFor>, since: number) =>
  rows<{ n: number }>(
    stub,
    'SELECT count(*) AS n FROM campaign_recipients WHERE sent_at >= ?',
    since
  ).then(r => r[0].n);

describe('shopper erasure on the store DO', () => {
  it('20 concurrent erasures: one wallet write-off, the in-window mail anonymised (cap intact), the order pseudonymised', async () => {
    const store = 'es-race';
    const stub = await seeded(store);
    const since = Date.now() - 86_400_000;
    expect(await capCount(stub, since)).toBe(1);
    const r = await Promise.all(
      Array.from({ length: 20 }, () => op(stub, store, 'eraseShopper', args))
    );
    expect(r.filter(a => !a.ok)).toEqual([]);
    const forfeits = r.map(
      a => decodeRpc<{ walletForfeited: number }>((a as { json: string }).json).walletForfeited
    );
    expect(forfeits.reduce((s, n) => s + n, 0)).toBe(500);
    expect(
      await rows(stub, "SELECT id FROM wallet_transactions WHERE type = 'expire'")
    ).toHaveLength(1);
    expect(await rows(stub, 'SELECT balance FROM customer_wallets')).toEqual([{ balance: 0 }]);
    expect(await rows(stub, "SELECT note FROM wallet_transactions WHERE id = 't1'")).toEqual([
      { note: null },
    ]);
    // the send cap still counts the mail sent an hour ago, as a tombstone; the old and the unsent are gone
    expect(await capCount(stub, since)).toBe(1);
    const rec = await rows<Record<string, unknown>>(
      stub,
      'SELECT id, email, provider_message_id, error FROM campaign_recipients'
    );
    expect(rec).toEqual([
      { id: 'r1', email: 'erased-r1@anonymized.local', provider_message_id: null, error: null },
    ]);
    expect(await rows(stub, 'SELECT id FROM newsletter_subscribers')).toEqual([]);
    const o = await rows<Record<string, unknown>>(
      stub,
      'SELECT customer_id, shipping_address, customer_notes, buyer_key, total FROM orders'
    );
    expect(o).toEqual([
      {
        customer_id: null,
        shipping_address: '{"anonymized":true}',
        customer_notes: null,
        buyer_key: null,
        total: 1500,
      },
    ]);
  });

  it('a replay merges the SAVED scope with a fresh read: what was unlinked is remembered, what arrived since is erased too', async () => {
    const store = 'es-replay';
    const stub = await seeded(store);
    type R = {
      orderIds: string[];
      buyerKeys: string[];
      receiptIds: string[];
      replayed: boolean;
      provenBuyerKey: string | null;
    };
    const run = async (extra: object = {}) =>
      decodeRpc<R>(
        ((await op(stub, store, 'eraseShopper', { ...args, ...extra })) as { json: string }).json
      );
    await rows(
      stub,
      "INSERT INTO instapay_order_receipts (id, store_id, order_id, storage_key, mime_type, size_bytes, sha256, created_at) VALUES ('rc1', ?, 'o1', 'k/1', 'image/png', 1, 's1', 1)",
      store
    );
    const first = await run({ provenBuyerKey: 'b'.repeat(64) });
    expect(first).toMatchObject({
      replayed: false,
      orderIds: ['o1'],
      receiptIds: ['rc1'],
      provenBuyerKey: 'b'.repeat(64),
    });
    expect(await rows(stub, 'SELECT customer_id FROM orders')).toEqual([{ customer_id: null }]);
    // between the attempts: a new order of the same shopper and a receipt filed on it
    await rows(
      stub,
      "INSERT INTO orders (id, store_id, customer_id, order_number, subtotal, total, shipping_address, billing_address, buyer_key, created_at, updated_at) VALUES ('o2', ?, 'u1', 'EB-2', 1, 1, '{}', '{}', ?, 5, 5)",
      store,
      'c'.repeat(64)
    );
    await rows(
      stub,
      "INSERT INTO instapay_order_receipts (id, store_id, order_id, storage_key, mime_type, size_bytes, sha256, created_at) VALUES ('rc2', ?, 'o2', 'k/2', 'image/png', 1, 's2', 1)",
      store
    );
    const again = await run();
    expect(again).toMatchObject({ replayed: true, provenBuyerKey: 'b'.repeat(64) });
    expect(again.orderIds).toEqual(['o1', 'o2']);
    expect(again.receiptIds).toEqual(['rc1', 'rc2']);
    expect(again.buyerKeys).toContain('c'.repeat(64));
    expect(await rows(stub, 'SELECT id FROM orders WHERE customer_id IS NOT NULL')).toEqual([]);
    expect(
      await rows(stub, 'SELECT id FROM instapay_order_receipts WHERE personal_scrubbed_at IS NULL')
    ).toEqual([]);
  });

  it('finalizeErasure deletes the ledger row; the nightly alarm purges one past its TTL', async () => {
    const store = 'es-final';
    const stub = await seeded(store);
    await op(stub, store, 'eraseShopper', args);
    expect(await rows(stub, 'SELECT user_id FROM erasure_ledger')).toEqual([{ user_id: 'u1' }]);
    const f = await op(stub, store, 'finalizeErasure', { userId: 'u1' });
    expect(decodeRpc<{ deleted: number }>((f as { json: string }).json)).toEqual({ deleted: 1 });
    expect(await rows(stub, 'SELECT user_id FROM erasure_ledger')).toEqual([]);
    expect(
      decodeRpc<{ deleted: number }>(
        ((await op(stub, store, 'finalizeErasure', { userId: 'u1' })) as { json: string }).json
      )
    ).toEqual({ deleted: 0 });
    // a row whose finalize never came (the Postgres half kept failing) is purged by the alarm, not by the next erasure
    await rows(
      stub,
      "INSERT INTO erasure_ledger (user_id, store_id, scope, created_at) VALUES ('stale', ?, '{}', 1)",
      store
    );
    await stub.ensureBackupAlarm();
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await rows(stub, 'SELECT user_id FROM erasure_ledger')).toEqual([]);
  });

  it('an admin role is refused and nothing changes', async () => {
    const store = 'es-admin';
    const stub = await seeded(store);
    const a = await op(stub, store, 'eraseShopper', { ...args, role: 'super_admin' });
    expect(a).toMatchObject({ ok: false, code: 'FORBIDDEN', status: 403 });
    expect(await rows(stub, 'SELECT balance FROM customer_wallets')).toEqual([{ balance: 500 }]);
    expect(await rows(stub, 'SELECT customer_id FROM orders')).toEqual([{ customer_id: 'u1' }]);
  });
});

// Smart Layer review (Opus, Low): erasing a shopper also removes the assistant's masked journal rows that name them
// (masking removes phones, e-mails and cards, not names).
describe('eraseShopper and a customer record with the same contact', () => {
  it.each([
    ['proven e-mail: scrubbed, no review', { emailVerified: true }, 'Erased', false],
    ['unproven contact: left as it is, review asked', { emailVerified: false }, 'Mona', true],
  ])('%s', async (_name, extra, firstName, review) => {
    const store = `crm-contact-${review}`;
    const stub = await seeded(store);
    await rows(
      stub,
      "INSERT INTO customers (id, store_id, first_name, last_name, email, phone, created_at, updated_at) VALUES ('crm9', ?, 'Mona', 'S', 'shop@example.test', '+201011111111', 1, 1)",
      store
    );
    const r = (await op(stub, store, 'eraseShopper', { ...args, ...extra })) as { json: string };
    expect(JSON.parse(r.json)).toMatchObject({ crmChecked: true, crmAmbiguous: review });
    expect(r.json).not.toContain('shop@example.test');
    expect(await rows(stub, "SELECT first_name FROM customers WHERE id = 'crm9'")).toEqual([
      { first_name: firstName },
    ]);
  });
});

describe('eraseShopper and the assistant journal', () => {
  it('deletes sl_turns and sl_audit rows naming the shopper and keeps the others', async () => {
    const store = 'sl-erase-1';
    const stub = await seeded(store);
    const x = (sql: string, ...b: unknown[]) => rows(stub, sql, ...b);
    await x(
      "INSERT INTO customers (id, store_id, first_name, last_name, email, phone, created_at, updated_at) VALUES ('crm1', ?, 'منى', 'السيد', 'shop@example.test', '+201011111111', 1, 1)",
      store
    );
    const call = (o: string, a: unknown[]) => stub.smartLayerOp(store, o, JSON.stringify(a));
    const turn = (id: string, text: string) => ({
      id,
      storeId: store,
      conversationId: 'c',
      userId: 'm',
      role: 'assistant',
      maskedText: text,
      at: Date.now(),
      releaseId: 'r',
    });
    await call('appendTurn', [turn('a', 'لقيت العميلة منى السيد في القايمة')]);
    await call('appendTurn', [turn('b', 'مبيعات النهاردة 1000 جنيه')]);
    // A DIFFERENT shopper who shares the first name is untouched; a row naming the customer id goes; a longer word containing the name does not match.
    await call('appendTurn', [turn('c', 'العميلة منى الشريف طلبت شحن')]);
    await call('appendTurn', [turn('d', 'customer crm1 asked for a refund')]);
    await call('appendTurn', [turn('e', 'منى السيدة الفاضلة')]);
    const audit = (id: string, p: string) => ({
      id,
      storeId: store,
      userId: 'm',
      turnId: id,
      at: Date.now(),
      releaseId: 'r',
      maskedPrompt: p,
      maskedOutput: '',
      rails: {},
      toolsOffered: [],
      toolCalls: [],
      outcome: 'answered',
      inputTokens: 0,
      outputTokens: 0,
      model: 'm',
    });
    await call('appendAudit', [audit('x1', 'دور على منى السيد')]);
    await call('appendAudit', [audit('x2', 'مبيعات النهاردة')]);
    expect((await op(stub, store, 'eraseShopper', args)).ok).toBe(true);
    expect(await rows(stub, 'SELECT id FROM sl_turns')).toEqual([
      { id: 'b' },
      { id: 'c' },
      { id: 'e' },
    ]);
    expect(await rows(stub, 'SELECT id FROM sl_audit')).toEqual([{ id: 'x2' }]);
  });
});

// QA98-ALIAS-1/2 security, on the path production runs (the store DO, no Postgres): erasure deletes only the account's OWN consent rows.
// Guest groups are built from unverified order data: an attacker's guest order may carry a victim's phone, which must give the
// attacker's erasure no reach over the victim's rows (the victim's opt-out included).
describe('shopper erasure never reaches another person through a guest order', () => {
  it("attacker's erasure leaves the victim's opt-out intact; the victim's own erasure removes the victim's rows", async () => {
    const store = 'es-group-sec';
    const stub = await seeded(store);
    const x = (sql: string, ...b: unknown[]) => rows(stub, sql, ...b);
    const consent = (id: string, key: string, phoneKey: string, granted: number) =>
      x(
        "INSERT INTO sms_marketing_consents (id, store_id, customer_key, phone, phone_key, granted, revoked_at, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?, ?, 1, 1)",
        id,
        store,
        key,
        phoneKey,
        granted,
        granted ? null : 5
      );
    await consent('victim-optout', 'victim@example.test', '201000000001', 0); // the victim withdrew
    await consent('attacker-own', 'attacker@example.test', '201099999999', 1);
    // the attacker's guest order uses the victim's phone with the attacker's email (links them in a guest group)
    await x(
      'INSERT INTO orders (id, store_id, customer_id, order_number, subtotal, total, shipping_address, billing_address, created_at, updated_at) VALUES (\'og\', ?, NULL, \'EB-G\', 1, 1, \'{"email":"attacker@example.test","phone":"01000000001"}\', \'{}\', 1, 1)',
      store
    );
    const attacker = {
      ...args,
      userId: 'ua',
      email: 'attacker@example.test',
      phone: '+201099999999',
      smsPhoneKey: '201099999999',
    };
    const a = await op(stub, store, 'eraseShopper', attacker);
    expect(a.ok).toBe(true);
    const left = await x('SELECT id FROM sms_marketing_consents ORDER BY id');
    expect(left).toEqual([{ id: 'victim-optout' }]); // own row gone, the victim's opt-out untouched
    const victim = {
      ...args,
      userId: 'uv',
      email: 'victim@example.test',
      phone: '+201000000001',
      smsPhoneKey: '201000000001',
    };
    expect((await op(stub, store, 'eraseShopper', victim)).ok).toBe(true);
    expect(await x('SELECT id FROM sms_marketing_consents')).toEqual([]);
  });
});
