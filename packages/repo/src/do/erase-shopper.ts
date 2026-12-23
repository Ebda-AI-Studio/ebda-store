import { applyWalletEntry } from './refund';
import { scrubReceiptsForOrders } from './instapay-receipts';
import { redactCards } from './redact-cards';
import { refreshCustomerIndex } from './search-customers';
import { ensureSmartLayerSchema, runSmartLayerOp } from './smart-layer';
import { MoneyError, type SyncSql } from './sync-sql';

/**
 * A shopper's account erasure on the StoreDO (INFRA-CF-1 R6a, Ruling CF-R6A-3): the store-owned half of
 * `AuthService.eraseAccount`, ONE section. The `users` row, its tokens and passkeys are platform data and stay in Postgres /
 * the identity service; everything the store holds about the shopper is here.
 *
 * THE SCOPE IS PERSISTED FIRST: the shopper's order ids, their buyer keys, the proven number's key and the receipts to delete are
 * read from rows this very section is about to unlink, so the first thing it does is write them to `erasure_ledger` (keyed by
 * the user id). The caller commits the Postgres half AFTER this section; if that fails, the retry finds the orders already
 * unlinked and would derive an empty scope, so a replay uses the SAVED scope instead and returns it (the Customer Intelligence
 * erase and the screenshot deletes are driven by it).
 *
 * It follows the Postgres function table by table. WHERE Postgres anonymises, so does this (the legal-record rules), and where
 * it deletes, this deletes; `tests/integration/repo-factory-erase-shopper-contract.test.ts` compares the rows of both backends
 * and `tests/unit/erase-shopper-parity.test.ts` pins every table the erasure registry deletes or scrubs to one of: handled
 * here, kept like Postgres keeps it (with the reason), or not a shopper's data.
 *
 *  orders            kept for the tax record (Egypt MOF >= 5y): customer link, both address snapshots, customer notes, buyer
 *                    key, area key and checkout network address go; totals, lines, number stay. The network address only feeds the
 *                    24 h limit on open unpaid orders; a shopper's own closure is refused while an order is open (the merchant route
 *                    and the retention job are not)
 *  shipments         kept (tracking, outcome), the delivery address goes
 *  returns           kept (money history), the text the shopper typed goes
 *  reviews           kept (anonymous review is valid content), author link goes
 *  webhook payloads  `data.customer` removed from the shopper's orders' deliveries and from any with their e-mail
 *  instapay receipts personal fields scrubbed and marked so the screenshots are deleted (the ids come back for the R2 delete)
 *  wallet            the ledger is a FINANCIAL record: kept, free-text notes nulled, a remaining balance written off with an
 *                    `expire` entry (never deleted); loyalty points / transactions are deleted
 *  CRM row           scrubbed, not deleted (analytics survive): the linked row, and a row that alone matches a PROVEN e-mail or
 *                    phone. Several matches, or a match on an unproven contact, scrub nothing and the result asks for a review
 *                    (another data subject's record is never destroyed)
 *  campaign mail     a recipient row SENT inside the send-cap window is anonymised (tombstone address, every link cleared), so
 *                    the store's 24h cap keeps counting it; every other row of the address is deleted. Erasure must never
 *                    hand a store its send cap back.
 *  consents          SMS deleted; WhatsApp deleted except an opt-out the number's real owner may still rely on (unlinked)
 *  everything else the shopper owns (addresses, carts, wishlists, push, B2B applications) deleted
 */
export const WALLET_FORFEIT_NOTE = 'Forfeited on account erasure';
/** How long a ledger row is kept: past this a half-finished erasure can no longer be resumed from it. */
export const ERASURE_LEDGER_TTL_MS = 30 * 86_400_000;
export const ERASURE_LEDGER_DDL = `CREATE TABLE IF NOT EXISTS erasure_ledger (
  user_id TEXT PRIMARY KEY, store_id TEXT NOT NULL, scope TEXT NOT NULL, created_at INTEGER NOT NULL)`;
interface LedgerScope {
  orderIds: string[];
  buyerKeys: string[];
  since: number | null;
  receiptIds: string[];
  provenBuyerKey: string | null;
}

/** Drop ledger rows older than the TTL. Run at every erasure AND by the nightly alarm, so a stuck row never outlives it. */
export function purgeErasureLedger(db: SyncSql, now = Date.now()): number {
  db.run(ERASURE_LEDGER_DDL, []);
  return db.run('DELETE FROM erasure_ledger WHERE created_at < ?', [now - ERASURE_LEDGER_TTL_MS])
    .changes;
}

/** The erasure is complete (the Postgres half committed and the downstream erase was queued): the saved scope goes. Idempotent. */
export function finalizeErasure(
  db: SyncSql,
  a: { storeId: string; userId: string }
): { deleted: number } {
  if (!a.storeId || !a.userId) NOT_FOUND();
  db.run(ERASURE_LEDGER_DDL, []);
  return {
    deleted: db.run('DELETE FROM erasure_ledger WHERE user_id = ? AND store_id = ?', [
      a.userId,
      a.storeId,
    ]).changes,
  };
}

/** Order / return states that are still in flight: closing the account under them would orphan a delivery or a refund. */
const OPEN_ORDER_STATUSES = [
  'pending',
  'awaiting_payment_confirmation',
  'confirmed',
  'processing',
  'shipped',
] as const;
const OPEN_RETURN_STATUSES = ['pending', 'approved', 'shipped', 'received', 'inspecting'] as const;

export const ANONYMIZED_ADDRESS = '{"anonymized":true}';

/**
 * What an order's shipments and returns hold about the person: the delivery address and area, the link to the printed label, the
 * courier's free text (booking message, return reason text, description and place of each status step), and the text the shopper
 * typed on a return.
 * The rows stay (tracking, amounts, each status with its time, the reason codes are the store's record). Used by the account
 * erasure and by the 5-year order clean-up, so the two cannot drift. Idempotent.
 */
export function scrubOrderCopies(db: SyncSql, storeId: string, orderIds: string[]): void {
  if (orderIds.length === 0) return;
  const ids = JSON.stringify(orderIds);
  db.run(
    `UPDATE shipments SET delivery_address = ?, area_key = NULL, error = NULL, return_reason_raw = NULL,
            label_url = NULL,
            status_history = (
              SELECT json_group_array(json_remove(h.value, '$.description', '$.location'))
                FROM json_each(shipments.status_history) h WHERE h.type = 'object'
            )
      WHERE store_id = ? AND order_id IN (SELECT value FROM json_each(?))`,
    [ANONYMIZED_ADDRESS, storeId, ids]
  );
  db.run(
    `UPDATE returns SET reason_detail = NULL, customer_notes = NULL
      WHERE store_id = ? AND order_id IN (SELECT value FROM json_each(?))`,
    [storeId, ids]
  );
}

export interface EraseShopperInput {
  storeId: string;
  userId: string;
  /** Platform role of the account: anything but `customer` is refused (an admin account is a business identity). */
  role: string;
  email: string | null;
  phone: string | null;
  /** The account proved this e-mail. Unset = not proven: it then selects no other record. */
  emailVerified?: boolean;
  /** SMS consent phone key of the profile phone (`smsConsentPhoneKey`), computed by the Worker. */
  smsPhoneKey: string | null;
  /** The buyer key of the profile phone, ONLY when that phone is proven to be this account's (WA-CONSENT-PROOF-1). */
  provenBuyerKey: string | null;
  actorId: string;
  /** Send-cap window in ms (`SEND_CAP_WINDOW_MS`). */
  capWindowMs: number;
  /**
   * Self-service closure only: refuse (409, before anything is written) while the shopper has an order still moving or a return
   * not yet settled. Off for the retention cron and the merchant route, which erase an account regardless.
   */
  refuseOpen?: boolean;
  now?: number;
}

export interface EraseShopperResult {
  /** The shopper's own orders (for the Customer Intelligence erase scope): ids, their buyer-key hashes, the earliest order time. */
  orderIds: string[];
  buyerKeys: string[];
  since: number | null;
  /** The proven current-number buyer key the erasure used (the saved one on a replay). */
  provenBuyerKey: string | null;
  /** true when the scope came from the erasure ledger of an earlier, partly completed attempt. */
  replayed: boolean;
  /** Receipt screenshots to delete from the private bucket after this commits. */
  receiptIds: string[];
  crmChecked: boolean;
  crmRowsScrubbed: number;
  crmAmbiguous: boolean;
  walletForfeited: number;
  walletNotesScrubbed: boolean;
}

/** lib/audit-meta-redact.ts's direct identifiers without address, payer and message; tests/unit/erase-shopper-parity pins it. */
// pq-allow(unused-export): test seam, imported by tests/unit/erase-shopper-parity.test.ts
export const SHOP_LOG_IDENTIFIER_KEYS = [
  'email',
  'phone',
  'mobile',
  'ip',
  'ipAddress',
  'ip_address',
  'userAgent',
  'user_agent',
  'name',
  'firstName',
  'lastName',
  'fullName',
  'payerName',
];
const paths = (at: string) => SHOP_LOG_IDENTIFIER_KEYS.map(k => `'$${at}."${k}"'`).join(', ');
// two calls: D1 and Durable Object SQLite cap the arguments of one function at 32
const DETAILS_UNLINKED = `json_remove(json_remove(json_remove(details, ${paths('')}), ${paths('."before"')}), ${paths('."after"')})`;

/** Rows the shopper wrote keep what was done and when, not from where or their identifiers. Money facts in `details` stay. */
function scrubShopLog(db: SyncSql, storeId: string, userId: string): number {
  return db.run(
    // an admin who acted as the shopper (`impersonatedBy`) keeps the address and browser on the row: they are the admin's
    `UPDATE audit_logs SET
       ip_address = CASE WHEN json_extract(details, '$.impersonatedBy') IS NULL THEN NULL ELSE ip_address END,
       user_agent = CASE WHEN json_extract(details, '$.impersonatedBy') IS NULL THEN NULL ELSE user_agent END,
       details = ${DETAILS_UNLINKED}
      WHERE store_id = ? AND user_id = ?`,
    [storeId, userId]
  ).changes;
}

/**
 * For a log row that landed late (a queued retry): cleans the rows of a shopper who is being or has been erased here, and
 * does nothing for anyone else. The saved ledger covers a running erasure, `erased_at` a finished one.
 */
export function scrubErasedShopperLog(
  db: SyncSql,
  a: { storeId: string; userId: string }
): { scrubbed: number } {
  if (!a.storeId || !a.userId) NOT_FOUND();
  return db.transactionSync(() => {
    db.run(ERASURE_LEDGER_DDL, []);
    const running = db.all('SELECT 1 FROM erasure_ledger WHERE user_id = ? AND store_id = ?', [
      a.userId,
      a.storeId,
    ]);
    // the sign-in table is created by the first shopper account (customer-auth.ts, which imports this file)
    const hasAccounts = db.all(
      `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_cauth_users'`,
      []
    );
    const finished = hasAccounts.length
      ? db.all('SELECT 1 FROM _cauth_users WHERE id = ? AND erased_at IS NOT NULL', [a.userId])
      : [];
    return {
      scrubbed: running.length || finished.length ? scrubShopLog(db, a.storeId, a.userId) : 0,
    };
  });
}

const NOT_FOUND = (): never => {
  throw new MoneyError('BAD_ARGS', 'erase input', 400);
};

export function eraseShopper(db: SyncSql, a: EraseShopperInput): EraseShopperResult {
  if (!a.storeId || !a.userId) NOT_FOUND();
  if (a.role !== 'customer')
    throw new MoneyError('FORBIDDEN', 'Admin accounts cannot be erased via this endpoint', 403);
  const now = a.now ?? Date.now();
  const { storeId, userId } = a;
  const out: EraseShopperResult = {
    orderIds: [],
    buyerKeys: [],
    since: null,
    provenBuyerKey: null,
    replayed: false,
    receiptIds: [],
    crmChecked: false,
    crmRowsScrubbed: 0,
    crmAmbiguous: false,
    walletForfeited: 0,
    walletNotesScrubbed: false,
  };
  return db.transactionSync(() => {
    // -1. expected refusals, decided BEFORE the ledger or any other write (a refusal leaves nothing behind)
    if (a.refuseOpen) {
      // A replay (ledger row exists) counts only activity AFTER the closure began: returns keep customer_id through the erase, so a
      // pre-closure open return must not block the sweep forever. The first closure (no ledger row) refuses on everything.
      const hasLedger =
        db.all(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'erasure_ledger'`, [])
          .length > 0;
      const since = Number(
        (hasLedger
          ? db.all('SELECT created_at FROM erasure_ledger WHERE user_id = ? AND store_id = ?', [
              userId,
              storeId,
            ])[0]?.created_at
          : undefined) ?? -1
      );
      const n = (sql: string) => Number(db.all(sql, [storeId, userId, since])[0]?.n ?? 0);
      if (
        n(`SELECT COUNT(*) AS n FROM orders WHERE store_id = ? AND customer_id = ? AND created_at > ?
             AND status IN (${OPEN_ORDER_STATUSES.map(x => `'${x}'`).join(',')})`) > 0
      )
        throw new MoneyError('ACCOUNT_HAS_OPEN_ORDERS', 'shopper has an open order', 409);
      if (
        n(`SELECT COUNT(*) AS n FROM returns WHERE store_id = ? AND customer_id = ? AND created_at > ?
             AND status IN (${OPEN_RETURN_STATUSES.map(x => `'${x}'`).join(',')})`) > 0
      )
        throw new MoneyError(
          'ACCOUNT_HAS_OPEN_RETURN',
          'shopper has an open return or refund',
          409
        );
    }
    // 0. the erasure scope, saved BEFORE any destructive step. A replay MERGES the saved scope with a fresh read (an order
    //    placed, a receipt filed between the attempts is still erased); the merged scope is saved again. Only ids and
    //    hashes are kept, and only what a resume needs: order ids, their buyer-key hashes, the earliest order day, receipt ids.
    db.run(ERASURE_LEDGER_DDL, []);
    purgeErasureLedger(db, now);
    const row = db.all('SELECT scope FROM erasure_ledger WHERE user_id = ? AND store_id = ?', [
      userId,
      storeId,
    ])[0];
    const saved: LedgerScope | null = row ? (JSON.parse(row.scope as string) as LedgerScope) : null;
    const fresh = db.all(
      'SELECT id, buyer_key, created_at FROM orders WHERE store_id = ? AND customer_id = ?',
      [storeId, userId]
    );
    const orderIdSet = new Set([...(saved?.orderIds ?? []), ...fresh.map(r => r.id as string)]);
    const buyerKeySet = new Set([
      ...(saved?.buyerKeys ?? []),
      ...fresh.flatMap(r => (r.buyer_key ? [r.buyer_key as string] : [])),
    ]);
    const sinceCandidates = [
      ...(saved?.since != null ? [saved.since] : []),
      ...fresh.map(r => r.created_at as number),
    ];
    const freshReceipts = orderIdSet.size
      ? db
          .all(
            `SELECT id FROM instapay_order_receipts WHERE store_id = ? AND image_deleted_at IS NULL
                AND order_id IN (SELECT value FROM json_each(?))`,
            [storeId, JSON.stringify([...orderIdSet])]
          )
          .map(r => r.id as string)
      : [];
    const scope: LedgerScope = {
      orderIds: [...orderIdSet].sort(),
      buyerKeys: [...buyerKeySet].sort(),
      since: sinceCandidates.length ? Math.min(...sinceCandidates) : null,
      receiptIds: [...new Set([...(saved?.receiptIds ?? []), ...freshReceipts])].sort(),
      provenBuyerKey: saved?.provenBuyerKey ?? a.provenBuyerKey ?? null,
    };
    db.run(
      `INSERT INTO erasure_ledger (user_id, store_id, scope, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET scope = excluded.scope`,
      [userId, storeId, JSON.stringify(scope), now]
    );
    out.replayed = !!saved;
    out.orderIds = scope.orderIds;
    out.buyerKeys = scope.buyerKeys;
    out.since = scope.since;
    out.receiptIds = scope.receiptIds;
    out.provenBuyerKey = scope.provenBuyerKey;
    const orderIds = scope.orderIds;
    const provenKey = scope.provenBuyerKey;

    // 1. the assistant's change cards, FIRST: the steps below cut the links they are found by (ids; e-mail and phone only where a tool takes them; never a name)
    ensureSmartLayerSchema(db);
    const linked = (sql: string, ...p: unknown[]): string[] =>
      db.all(sql, [storeId, ...p]).map(r => String(r.id));
    // Who is this in the merchant's CRM? Resolved ONCE, for the cards here and the scrub in step 8: the linked row, and a single-row match on an e-mail or phone
    // PROVEN to be theirs. A typed, unproven one can be another customer's. The phone proof is the CURRENT one, never the key saved by an earlier attempt.
    const email1 = a.emailVerified ? a.email : null;
    const phone1 = a.provenBuyerKey ? a.phone : null;
    const crmIds = new Set(
      linked('SELECT id FROM customers WHERE store_id = ? AND user_id = ?', userId)
    );
    for (const same of [
      email1
        ? linked('SELECT id FROM customers WHERE store_id = ? AND lower(email) = lower(?)', email1)
        : [],
      phone1 ? linked('SELECT id FROM customers WHERE store_id = ? AND phone = ?', phone1) : [],
    ]) {
      if (same.length === 1) crmIds.add(same[0]!);
      else if (same.length > 1) out.crmAmbiguous = true;
    }
    // A record found only by an UNPROVEN contact is never changed (it can be another customer's). The result says that a record with the same contact needs review.
    for (const same of [
      a.email && !email1
        ? linked('SELECT id FROM customers WHERE store_id = ? AND lower(email) = lower(?)', a.email)
        : [],
      a.phone && !phone1
        ? linked('SELECT id FROM customers WHERE store_id = ? AND phone = ?', a.phone)
        : [],
    ])
      if (same.some(id => !crmIds.has(id))) out.crmAmbiguous = true;
    const inOrders = JSON.stringify(orderIds);
    redactCards(db, {
      ids: [
        userId,
        ...crmIds,
        ...orderIds,
        ...linked('SELECT id FROM reviews WHERE store_id = ? AND customer_id = ?', userId),
        ...linked('SELECT id FROM returns WHERE store_id = ? AND customer_id = ?', userId),
        ...linked(
          'SELECT id FROM instapay_order_receipts WHERE store_id = ? AND order_id IN (SELECT value FROM json_each(?))',
          inOrders
        ),
        ...linked(
          `SELECT id FROM backorder_lines WHERE store_id = ? AND order_item_id IN
             (SELECT i.id FROM order_items i WHERE i.order_id IN (SELECT value FROM json_each(?)))`,
          inOrders
        ),
        ...linked(
          'SELECT id FROM wholesale_applications WHERE store_id = ? AND user_id = ?',
          userId
        ),
      ],
      emails: [email1 ?? ''],
      phones: [phone1 ?? ''],
    });

    // 2. webhook delivery log (Ruling WH-7): the shopper's contact data leaves the stored payloads
    const email = a.email?.trim().toLowerCase() || null;
    if (orderIds.length > 0 || email)
      db.run(
        `UPDATE webhook_deliveries SET payload = json_remove(payload, '$.data.customer')
          WHERE store_id = ? AND json_extract(payload, '$.data.customer') IS NOT NULL
            AND (json_extract(payload, '$.data.order.id') IN (SELECT value FROM json_each(?))
                 OR lower(json_extract(payload, '$.data.customer.email')) = ?)`,
        [storeId, JSON.stringify(orderIds), email]
      );

    // 3. InstaPay receipts of those orders (the screenshot ids are in the saved scope)
    if (orderIds.length > 0) scrubReceiptsForOrders(db, { orderIds, now });

    // 3b. Customer Intelligence capture rows (append-only; the trigger lets buyer_key go to NULL only while the erasure flag is
    //     up, raised and lowered inside this section). The shopper's own order keys, and the proven current number's key.
    const buyerKeys = [...new Set([...scope.buyerKeys, ...(provenKey ? [provenKey] : [])])];
    if (buyerKeys.length > 0) {
      const flag = (v: 0 | 1) =>
        db.run(
          "INSERT INTO do_flags (name, value) VALUES ('erasure', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
          [v]
        );
      flag(1);
      db.run(
        'UPDATE commerce_outcomes SET buyer_key = NULL WHERE store_id = ? AND buyer_key IN (SELECT value FROM json_each(?))',
        [storeId, JSON.stringify(buyerKeys)]
      );
      flag(0);
    }

    // 3c. delivery log rows (NZ-AN-1, security review): `recipient_phone_hash` is the hash of a phone the shopper merely TYPED on
    //     an order, so deleting by every order buyer key would erase ANOTHER person's history (A enters B's number). Only rows
    //     provably tied to this shopper go: (a) rows whose idempotency key ends `_<order number>` of one of THEIR orders (the
    //     dispatcher keys a message `sms_<store>_<event>_<order number>`), and (b) rows keyed by the buyer key PROVEN to be theirs
    //     (`provenBuyerKey`: a verified phone). Never by an unverified order phone alone.
    const orderNumbers = orderIds.length
      ? db
          .all(
            'SELECT order_number FROM orders WHERE store_id = ? AND id IN (SELECT value FROM json_each(?)) AND order_number IS NOT NULL',
            [storeId, JSON.stringify(orderIds)]
          )
          .map(r => r.order_number as string)
      : [];
    if (orderNumbers.length > 0 || provenKey)
      db.run(
        `DELETE FROM notification_logs WHERE store_id = ? AND (
           (? IS NOT NULL AND recipient_phone_hash = ?)
           OR EXISTS (SELECT 1 FROM json_each(?) j
                      WHERE idempotency_key IS NOT NULL
                        AND substr(idempotency_key, -(length(j.value) + 1)) = '_' || j.value))`,
        [storeId, provenKey ?? null, provenKey ?? null, JSON.stringify(orderNumbers)]
      );

    // 4. orders keep money history, lose identity
    db.run(
      `UPDATE orders SET customer_id = NULL, shipping_address = ?, billing_address = ?, customer_notes = NULL,
              buyer_key = NULL, area_key = NULL, checkout_ip = NULL, checkout_request_hash = NULL
       WHERE store_id = ? AND customer_id = ?`,
      [ANONYMIZED_ADDRESS, ANONYMIZED_ADDRESS, storeId, userId]
    );
    scrubOrderCopies(db, storeId, orderIds);

    // 5. reviews keep the body, lose the author
    db.run('UPDATE reviews SET customer_id = NULL WHERE store_id = ? AND customer_id = ?', [
      storeId,
      userId,
    ]);

    // 6. pure-PII rows
    db.run('DELETE FROM addresses WHERE user_id = ?', [userId]);
    // onesignal_subscriptions: admin/staff push devices live on the platform D1 (Ruling NZ-C-11); a shopper has none.
    db.run('DELETE FROM abandoned_carts WHERE store_id = ? AND customer_id = ?', [storeId, userId]);
    db.run('DELETE FROM carts WHERE store_id = ? AND customer_id = ?', [storeId, userId]);
    // carts without this account that carry its PROVEN e-mail (typed for cart reminders): the address goes, the cart stays
    if (email1) {
      db.run(
        `UPDATE carts SET guest_email = NULL, guest_email_consent_at = NULL
          WHERE store_id = ? AND lower(guest_email) = lower(?)`,
        [storeId, email1.trim()]
      );
      db.run(
        `UPDATE abandoned_carts SET customer_email = NULL
          WHERE store_id = ? AND lower(customer_email) = lower(?)`,
        [storeId, email1.trim()]
      );
    }
    db.run('DELETE FROM wishlists WHERE store_id = ? AND user_id = ?', [storeId, userId]);
    db.run('DELETE FROM push_subscriptions WHERE store_id = ? AND customer_id = ?', [
      storeId,
      userId,
    ]);
    db.run('DELETE FROM loyalty_transactions WHERE store_id = ? AND customer_id = ?', [
      storeId,
      userId,
    ]);
    db.run('DELETE FROM loyalty_points WHERE store_id = ? AND customer_id = ?', [storeId, userId]);
    db.run('DELETE FROM wholesale_applications WHERE store_id = ? AND user_id = ?', [
      storeId,
      userId,
    ]);
    // the CRM row's user link is what grants a group price: severed, so an erased account never prices as a wholesaler
    db.run(
      'UPDATE customers SET user_id = NULL, group_id = NULL WHERE store_id = ? AND user_id = ?',
      [storeId, userId]
    );

    // 7. wallet: financial record kept, notes nulled, remaining balance written off
    const notes = db.run(
      `UPDATE wallet_transactions SET note = NULL WHERE store_id = ? AND customer_id = ?
          AND note IS NOT NULL AND note != ?`,
      [storeId, userId, WALLET_FORFEIT_NOTE]
    ).changes;
    out.walletNotesScrubbed = notes > 0;
    const wallets = db.all(
      'SELECT id, balance FROM customer_wallets WHERE store_id = ? AND customer_id = ? AND balance > 0',
      [storeId, userId]
    );
    for (const w of wallets) {
      const latest = db.all(
        'SELECT id FROM wallet_transactions WHERE store_id = ? AND wallet_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
        [storeId, w.id]
      )[0];
      const r = applyWalletEntry(db, {
        storeId,
        customerId: userId,
        amount: -(w.balance as number),
        type: 'expire',
        idempotencyKey: `erasure-forfeit:${w.id}:${(latest?.id as string | undefined) ?? 'none'}`,
        note: WALLET_FORFEIT_NOTE,
        actorId: a.actorId,
        now,
      });
      if (!r.replayed) out.walletForfeited += w.balance as number;
    }

    // 8. merchant CRM copy: the rows resolved in step 1
    out.crmChecked = !!(a.email || a.phone);
    if (crmIds.size > 0 || email1 || phone1) {
      const ids = crmIds;
      // The assistant's masked journal may name this person (a customer list it read for the merchant): those rows go with them, BEFORE the names are overwritten.
      // Identifying terms only: the id, e-mail, phone and the FULL name (both parts present). A first name alone also belongs to other shoppers.
      const fullName = (c: Record<string, unknown>): string[] => {
        const f = String(c.first_name ?? '').trim();
        const l = String(c.last_name ?? '').trim();
        return f && l ? [`${f} ${l}`, `${l} ${f}`] : [];
      };
      const terms: string[] = [email1 ?? '', phone1 ?? ''];
      for (const id of ids) {
        const c = db.all(
          'SELECT first_name, last_name, email, phone FROM customers WHERE id = ? AND store_id = ?',
          [id, storeId]
        )[0];
        if (c) terms.push(id, String(c.email ?? ''), String(c.phone ?? ''), ...fullName(c));
      }
      runSmartLayerOp(db, 'eraseMentions', [terms]);
      for (const id of ids) {
        db.run('DELETE FROM customer_addresses WHERE customer_id = ?', [id]);
        db.run(
          `UPDATE customers SET email = ?, first_name = 'Erased', last_name = 'User', phone = NULL, notes = NULL,
                  preferred_locale = NULL, last_locale_choice = NULL WHERE id = ? AND store_id = ?`,
          [`erased-${id}@anonymized.local`, id, storeId]
        );
      }
      out.crmRowsScrubbed = ids.size;
    }
    // 8b. the customer search index follows in the same section
    refreshCustomerIndex(db, { customerIds: crmIds, orderIds });

    // 9. newsletter + campaign mail
    if (a.email) {
      const norm = a.email.trim().toLowerCase();
      const since = now - a.capWindowMs;
      // sent inside the cap window: anonymised, never deleted, so the send cap keeps counting it
      for (const r of db.all(
        'SELECT id FROM campaign_recipients WHERE store_id = ? AND email = ? AND sent_at >= ?',
        [storeId, norm, since]
      ))
        db.run(
          `UPDATE campaign_recipients SET email = ?, subscriber_id = NULL, customer_id = NULL,
                  provider_message_id = NULL, error = NULL WHERE id = ? AND store_id = ?`,
          [`erased-${r.id}@anonymized.local`, r.id, storeId]
        );
      db.run('DELETE FROM campaign_recipients WHERE store_id = ? AND email = ?', [storeId, norm]);
      db.run('DELETE FROM newsletter_subscribers WHERE store_id = ? AND email = ?', [
        storeId,
        norm,
      ]);
    }

    // 10. SMS-marketing consent: the shopper's own rows, plus guest-checkout rows under the same e-mail or phone
    const keys: Array<[string, unknown[]]> = [
      ['user_id = ?', [userId]],
      ['customer_key = ?', [userId]],
    ];
    if (a.email) keys.push(['customer_key = ?', [a.email.trim().toLowerCase()]]);
    if (a.smsPhoneKey) keys.push(['phone_key = ?', [a.smsPhoneKey]]);
    db.run(
      `DELETE FROM sms_marketing_consents WHERE store_id = ? AND (${keys.map(k => k[0]).join(' OR ')})`,
      [storeId, ...keys.flatMap(k => k[1])]
    );

    // 11. WhatsApp marketing consent: rows this account proved, plus its proven current number
    const wa = db
      .all(
        `SELECT buyer_key, granted, revoked_source, user_id FROM store_whatsapp_consents
        WHERE store_id = ? AND (user_id = ? ${a.provenBuyerKey ? 'OR buyer_key = ?' : ''})`,
        a.provenBuyerKey ? [storeId, userId, a.provenBuyerKey] : [storeId, userId]
      )
      .filter(r => r.user_id === userId || r.user_id === null);
    for (const r of wa) {
      const keepOptOut =
        r.buyer_key !== provenKey && r.granted === 0 && r.revoked_source === 'whatsapp';
      if (keepOptOut)
        db.run(
          'UPDATE store_whatsapp_consents SET user_id = NULL WHERE store_id = ? AND buyer_key = ?',
          [storeId, r.buyer_key]
        );
      else
        db.run('DELETE FROM store_whatsapp_consents WHERE store_id = ? AND buyer_key = ?', [
          storeId,
          r.buyer_key,
        ]);
    }

    // 12. the shop's log: rows the shopper wrote
    scrubShopLog(db, storeId, userId);
    return out;
  });
}
