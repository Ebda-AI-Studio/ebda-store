// Ambient types for the workspace SOURCE packages the Worker bundles. The API typechecks under NodeNext/CommonJS; those
// packages are ESM with extension-less imports (they typecheck under their own `bundler` tsconfig, `npm run typecheck`),
// so importing them by package name would pull their sources into THIS program and fail. The Worker therefore imports
// them under names TypeScript cannot resolve, declared here, and the real files are wired in by name:
//   '@ebda-src/repo'        -> packages/repo/src/index.ts
//   '@ebda-src/cf-schema'   -> packages/cf-schema/src/store/migrations.generated.ts
//   '@ebda-src/prisma-meta' -> packages/cf-schema/generated/prisma-meta.json (tests only: the Worker loads it as its own
//                              module through ./prisma-meta.ts, so it is not part of worker.js)
// in apps/api/wrangler.jsonc "alias" (esbuild), vitest.shared.ts workspaceAliases and the two apps/api vitest
// configs (vite). tests/unit/cf-repo-modules-shim.test.ts fails when a name declared here is missing from the real module.
// Same idea as ./cloudflare-modules.d.ts for `cloudflare:*`.
declare module '@ebda-src/cf-schema' {
  export const STORE_MIGRATIONS: ReadonlyArray<{ id: string; sql: string }>;
}
declare module '@ebda-src/prisma-meta' {
  const meta: unknown;
  export default meta;
}
declare module '@ebda-src/repo' {
  interface PremiumBudgetSql {
    exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
  }
  export function ensurePremiumBudgetStorage(sql: PremiumBudgetSql): void;
  export function createListExpiryTable(sql: PremiumBudgetSql): void;
  export function setListExpiry(sql: PremiumBudgetSql, k: string, exp: number): void;
  export function listExpiry(sql: PremiumBudgetSql, k: string): number | null;
  export function clearListExpiry(sql: PremiumBudgetSql, k: string): void;
  export function clearPassedListExpiry(sql: PremiumBudgetSql, k: string, now: number): void;
  export function removeListValues(sql: PremiumBudgetSql, k: string, v: string): void;
  export function removeNewestListValue(sql: PremiumBudgetSql, k: string, v: string): boolean;
  export function expirePremiumBudgetIdentifiers(sql: PremiumBudgetSql, currentDay: number): void;
  export type PremiumSettleStatus =
    | 'refunded'
    | 'exact'
    | 'over'
    | 'duplicate'
    | 'unknown'
    | 'stale'
    | 'invalid';
  export function settlePremiumBudget(
    sql: PremiumBudgetSql,
    settle: { storeId: string; attemptId: string; actual: number },
    day: number
  ): { status: PremiumSettleStatus; refund: number; reserved: number };
  export function debitPremiumBudget(
    sql: PremiumBudgetSql,
    claim: {
      storeId: string;
      attemptId: string;
      cost: number;
      platformCap: number;
      storeCap: number;
    },
    day: number,
    shardCap: number
  ): boolean;
  /** One product's pending vectors (do/search-vectors.ts `VectorWork`). */
  export interface VectorWork {
    productId: string;
    doc: string | null;
    words: string | null;
    docHash: string | null;
    wordsHash: string | null;
    needDoc: boolean;
    needWords: boolean;
    key: string;
  }
  /** The slice of a Vectorize index the product indexer uses. */
  export interface VectorizeLike {
    upsert(
      vectors: Array<{
        id: string;
        values: number[];
        namespace: string;
        metadata: Record<string, string | number | boolean>;
      }>
    ): Promise<unknown>;
    deleteByIds(ids: string[]): Promise<unknown>;
    query(
      values: number[],
      opts: {
        topK: number;
        namespace: string;
        filter?: Record<string, unknown>;
        returnMetadata?: 'none' | 'indexed' | 'all';
      }
    ): Promise<{ matches: Array<{ id: string; score: number }> }>;
  }
  /** STORE-QA-76: `quoteOrderRefund` (packages/repo/src/do/returns.ts) - the admin refund / new-return dialogs' read. */
  export interface RefundFigure {
    outside: number;
    wallet: number;
  }
  export interface RefundFigures {
    original: RefundFigure | null;
    outside: RefundFigure | null;
    storeCredit: RefundFigure | null;
  }
  export interface ReturnMoney extends RefundFigure {
    completed: boolean;
    method: string | null;
    everyLine: boolean;
  }
  export interface BackorderPayback {
    lineId: string;
    name: string;
    quantity: number;
    amount: number;
    owed: number;
    paidBack: number | null;
    method: string | null;
    reference: string | null;
    unbooked: boolean;
  }
  export interface OrderRefundQuote {
    orderId: string;
    orderNumber: string;
    status: string;
    paymentStatus: string;
    currency: string;
    customerId: string | null;
    total: number;
    paid: number;
    refunded: number;
    refundable: number;
    paymentProvider: string | null;
    returnable: { ok: true } | { ok: false; reason: 'NOT_DELIVERED' | 'GUEST_ORDER' };
    lines: Array<{
      orderItemId: string;
      productId: string;
      name: string;
      unitPrice: number;
      quantity: number;
      remaining: number;
      trackInventory: boolean;
      bundleGroupId: string | null;
    }>;
    shipping: number;
    /** delivery fee still refundable: shipping paid minus what earlier refunds already gave back (never below 0) */
    shippingRefundable: number;
    estimate: number | null;
    figures: RefundFigures | null;
    coversWholeOrder: boolean;
    feeFigures: { kept: RefundFigures; returned: RefundFigures } | null;
  }
  export interface InstapayReceiptRow {
    id: string;
    storeId: string;
    orderId: string;
    paymentId: string | null;
    storageKey: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    status: string;
    extractionStatus: string;
    extractionError: string | null;
    extracted: unknown;
    confidence: number | null;
    amountMinor: number | null;
    reference: string | null;
    referenceKey: string | null;
    transferredAt: number | null;
    payerName: string | null;
    payerAddress: string | null;
    payerMobile: string | null;
    payerBank: string | null;
    receiverName: string | null;
    receiverHandle: string | null;
    receiverMobile: string | null;
    note: string | null;
    expectedAmountMinor: number | null;
    expectedReceiver: string | null;
    flags: string[];
    reviewNote: string | null;
    reviewedBy: string | null;
    reviewedAt: number | null;
    submittedAt: number | null;
    imageDeletedAt: number | null;
    personalScrubbedAt: number | null;
    createdAt: number;
  }
  /** Opaque model metadata (packages/cf-schema/generated/prisma-meta.json). */
  export interface Meta {
    models: Record<string, unknown>;
    enums: Record<string, string[]>;
  }
  export interface SyncSql {
    all(sql: string, params: unknown[]): Record<string, unknown>[];
    run(sql: string, params: unknown[]): { changes: number };
    transactionSync<T>(fn: () => T): T;
  }
  export interface DoStorageLike {
    sql: {
      exec(
        query: string,
        ...bindings: unknown[]
      ): { toArray(): Record<string, unknown>[]; rowsWritten: number };
    };
    transactionSync<T>(fn: () => T): T;
    transaction<T>(fn: () => Promise<T>): Promise<T>;
  }
  export type SqlRunner = unknown;
  export class MoneyError extends Error {
    readonly code: string;
    readonly status: number;
    readonly meta?: Record<string, unknown>;
  }
  export function splitSql(sql: string): string[];
  export function doSqlRunner(storage: DoStorageLike): SqlRunner;
  export function doSyncSql(storage: DoStorageLike): SyncSql;
  export function createPrismaLite(
    meta: Meta,
    sql: SqlRunner,
    db?: 'store-do' | 'd1',
    opts?: { storeId?: string; unscoped?: boolean }
  ): unknown;
  export function ensureSearchIndex(db: SyncSql): void;
  export function ensurePaymentSchema(db: SyncSql): void;
  export function purgeErasureLedger(db: SyncSql, now?: number): number;
  export function scrubUserFromStoreDo(db: SyncSql, userId: string): { rows: number };
  /** Storefront customer auth on the StoreDO (N-9; rpc/customer-auth.ts). */
  export type AuthAnswer =
    | { ok: true; json: string }
    | { ok: false; code: string; status: number; message: string };
  export function answerAuthOp(db: SyncSql, op: string, argsJson: string): Promise<AuthAnswer>;
  export const AUTH_OP_NAMES: readonly string[];
  export function ensureCustomerAuthSchema(db: SyncSql): void;
  /** The assistant's journal on the StoreDO (Smart Layer, do/smart-layer.ts). */
  export type SmartLayerAnswer =
    | { ok: true; json: string }
    | { ok: false; code: string; status: number; message: string };
  /** `applyAssistantPrice`: one atomic price step (judge + product price + journal row) in the DO (do/smart-layer.ts). */
  export interface AssistantPriceCall {
    storeId: string;
    productId: string;
    changes: { price?: number; compareAtPrice?: number | null };
    priceDropPercent: number;
    windowMs: number;
    row: {
      id: string;
      storeId: string;
      previewId: string;
      userId: string;
      tool: string;
      agent: Record<string, unknown>;
    };
  }
  export type AssistantPriceAnswer =
    | { status: 'not_found' }
    | { status: 'invalid'; code: string }
    | {
        status: 'needs_approval';
        reasons: string[];
        fields: Record<string, { before: number | null; after: number | null }>;
      }
    | {
        status: 'applied';
        id: string;
        appliedAt: number;
        fields: Record<string, { before: number | null; after: number | null }>;
        name: string;
        productStatus: string;
      };
  export function answerSmartLayerOp(db: SyncSql, op: string, argsJson: string): SmartLayerAnswer;
  export function runSmartLayerOp(db: SyncSql, op: string, args: unknown): unknown;
  export function ensureSmartLayerSchema(db: SyncSql): void;
  export const SMART_LAYER_OPS: readonly string[];
  export const SMART_LAYER_TABLES: readonly string[];
  export const SMART_LAYER_RETENTION_MS: number;
  /** A shopper's address book on the StoreDO (do/address-book.ts). `AddressBookClient` is the store's prisma-lite client. */
  export type AddressAnswer =
    | { ok: true; json: string }
    | { ok: false; code: string; status: number; message: string };
  export interface AddressBookClient {
    $transaction<T>(fn: (tx: never) => Promise<T>): Promise<T>;
  }
  export function answerAddressOp(
    client: AddressBookClient,
    op: string,
    argsJson: string
  ): Promise<AddressAnswer>;
  export function purgeCustomerAuth(db: SyncSql, now?: number): number;
  export function scrubReceiptsForOrders(
    db: SyncSql,
    a: { orderIds: string[]; now?: number }
  ): number;
  export function routePaymentWebhook(
    d1: unknown,
    provider: string,
    ref: string
  ): Promise<{ storeId: string } | { retry: true; reason: 'unresolved_reference' }>;
  export function resolveStoreId(d1: unknown, kind: string, id: string): Promise<string | null>;
  /** platform/ai-call-meter.ts: the AI call meter's SQL on the platform D1 (ai_call_meter, ai_call_meter_daily). */
  export interface AiCallMeterHourlyRow {
    id: string;
    storeId: string;
    feature: string;
    model: string;
    outcome: string;
    rateVersion: string | null;
    hourStart: number;
  }
  export interface AiCallMeterRow {
    id: string;
    storeId: string | null;
    feature: string;
    model: string;
    outcome: string;
    inputTokens: number | null;
    outputTokens: number | null;
    cachedInputTokens: number | null;
    neuronsMilli: number | null;
    rateVersion: string | null;
    rateNote: string | null;
    at: number;
  }
  export interface AiCallMeterDayRow {
    storeId: string | null;
    feature: string;
    model: string;
    rateVersion: string;
    calls: number;
    unknownCalls: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    neuronsMilli: number;
    upperBoundCalls: number;
  }
  export interface AiCallMeterStoreMonthRow {
    storeId: string | null;
    model: string;
    calls: number;
    knownMilli: number;
    unknownCalls: number;
  }
  export function meterHourlyCall(d1: unknown, r: AiCallMeterHourlyRow): Promise<void>;
  export function meterCall(d1: unknown, r: AiCallMeterRow): Promise<void>;
  export function lastMeterDay(d1: unknown, fromDay?: string): Promise<string | null>;
  export function oldestMeterCallAt(d1: unknown): Promise<number | null>;
  export function meterDayTotals(
    d1: unknown,
    from: number,
    to: number
  ): Promise<AiCallMeterDayRow[]>;
  export function upsertMeterDayRows(
    d1: unknown,
    rows: ReadonlyArray<AiCallMeterDayRow & { id: string; day: string }>,
    updatedAt: number
  ): Promise<void>;
  export function deleteMeterCallsBefore(
    d1: unknown,
    cutoff: number,
    limit: number
  ): Promise<number>;
  export function meterRolledStoreModels(
    d1: unknown,
    fromDay: string,
    toDay: string,
    limit: number,
    storeId?: string
  ): Promise<AiCallMeterStoreMonthRow[]>;
  export function meterRawStoreModels(
    d1: unknown,
    from: number,
    to: number,
    limit: number,
    storeId?: string
  ): Promise<AiCallMeterStoreMonthRow[]>;
  /** platform/billing-cas.ts: guarded one-statement billing writes on the platform D1; each returns the rows it changed. */
  export function updatePendingClaim(
    d1: unknown,
    a: { storeId: string; claimId: string; takenBy: string | null },
    sets: ReadonlyArray<readonly [string, unknown]>
  ): Promise<number>;
  export function claimClosingMarker(
    d1: unknown,
    a: { id: string; key: string; userId: string }
  ): Promise<boolean>;
  export function hasClosingMarker(d1: unknown, key: string): Promise<boolean>;
  export function dropClosingMarker(d1: unknown, key: string): Promise<void>;
  export function takeSettingsLease(
    d1: unknown,
    a: { id: string; token: string; now: number; ttlMs: number }
  ): Promise<boolean>;
  export function releaseSettingsLease(
    d1: unknown,
    a: { id: string; token: string }
  ): Promise<void>;
  export function revertAutoConfirmation(
    d1: unknown,
    a: {
      storeId: string;
      id: string;
      actor: string;
      reason: string;
      now: number;
      graceUntil: number;
    }
  ): Promise<number>;
  export function drainEntityIndexOutbox(
    db: SyncSql,
    d1: unknown,
    opts?: {
      now?: number;
      limit?: number;
      afterId?: number;
      onlyIds?: readonly string[];
      includeDead?: boolean;
    }
  ): Promise<{
    written: number;
    failed: number;
    deadLettered: number;
    newlyDead: number;
    newlyAbandoned: number;
    conflicts: Array<{ kind: string; id: string; existing: string; attempted: string }>;
  }>;
  export function awaitEntityIndexed(
    db: SyncSql,
    d1: unknown,
    storeId: string,
    ids: ReadonlyArray<{ kind: string; id: string }>,
    opts?: { now?: number; afterId?: number; limit?: number }
  ): Promise<void>;
  export function outboxHighWater(db: SyncSql): number;
  export function paymentIndexIds(
    db: SyncSql,
    storeId: string,
    paymentId: string
  ): Array<{ kind: string; id: string }>;
  export function outboxRowsAfter(
    db: SyncSql,
    afterId: number
  ): Array<{ kind: string; id: string }>;
  export function nextOutboxAttempt(db: SyncSql): number | null;
  export const ABANDON_ATTEMPTS: number;
  export function deadLetterReport(db: SyncSql): {
    dead: number;
    abandoned: number;
    rows: Array<{
      outboxId: number;
      kind: string;
      id: string;
      storeId: string;
      attempts: number;
      abandoned: boolean;
    }>;
  };
  export function trialBalance(
    db: SyncSql,
    storeId: string
  ): {
    rows: Array<{ code: string; debit: number; credit: number }>;
    debit: number;
    credit: number;
    balanced: boolean;
  };
  export function postJournalEntry(db: SyncSql, a: Record<string, unknown>): unknown;
  export interface CheckoutInput {
    storeId: string;
    lines: Array<{ productId: string; variantId?: string; quantity: number }>;
    cart?: { id: string };
    paymentMethod?: string;
    shippingAddress: Record<string, unknown>;
  }
  export interface PlacedOrder {
    orderId: string;
    orderNumber: string;
    total: number;
  }
  export function placeOrder(db: SyncSql, input: CheckoutInput): PlacedOrder;
  export const READ_OPS: readonly [
    'findMany',
    'findFirst',
    'findUnique',
    'findFirstOrThrow',
    'findUniqueOrThrow',
    'count',
  ];
  export type ReadOp = (typeof READ_OPS)[number];
  export interface DoQuery {
    model: string;
    op: ReadOp;
    args?: Record<string, unknown>;
  }
  export type DoQueryResult =
    | { ok: true; json: string }
    | { ok: false; code: string; message: string; status?: number; json?: string };
  export function runReads(
    lite: Record<string, unknown>,
    queries: readonly DoQuery[]
  ): Promise<DoQueryResult>;
  export function rethrow(r: Extract<DoQueryResult, { ok: false }>): never;
  export function encodeRpc(value: unknown): string;
  export function decodeRpc<T = unknown>(text: string): T;
  export function wirePrismaNulls<T>(value: T): T;
  export function revivePrismaNulls<T>(value: T): T;
  export type DoTransport = (queries: DoQuery[]) => Promise<DoQueryResult>;
  export interface DoMutation {
    key?: string;
    ops: Array<{ model: string; op: string; args?: Record<string, unknown> }>;
  }
  export type DoMutateTransport = (m: DoMutation) => Promise<DoQueryResult>;
  export function runWrites(
    lite: Record<string, unknown>,
    sql: SqlRunner,
    m: DoMutation
  ): Promise<DoQueryResult>;
  export function ensureIdempotencySchema(sql: SqlRunner): void;
  export interface DoMoneyInFlight {
    paidUndelivered: number;
    awaitingTransferConfirmation: number;
    openReturns: number;
    codOutstanding: number;
    paymentsInDispute: number;
    unsettledPayouts: number;
    walletBalances: number;
  }
  export function moneyInFlightOnDo(db: SyncSql): DoMoneyInFlight;
  export function totalInFlight(f: DoMoneyInFlight): number;
  export function isStoreClosed(db: SyncSql): boolean;
  export function closeStore(db: SyncSql): void;
  export type CloseResult =
    | { closed: true; token: string | null }
    | { refused: true; counts: DoMoneyInFlight };
  export function closeIfNoMoneyInFlight(db: SyncSql): CloseResult;
  export function reopenAfterFailedDelete(db: SyncSql, token: string): { reopened: boolean };
  export function readStoreRecord(
    sql: SqlRunner,
    meta: Meta,
    storeId: string,
    fields?: string[]
  ): { record: Record<string, unknown>; missing: string[] } | null;
  export interface D1Like {
    prepare(sql: string): { bind(...v: unknown[]): unknown };
  }
  export function createD1Client(meta: Meta, d1: D1Like, opts?: object): Record<string, any>;
  export function applyStoreSettings(
    sql: SqlRunner,
    meta: Meta,
    storeId: string,
    fields: Record<string, unknown>
  ): { profile: string[]; config: string[]; directoryOnly: string[] };
  export type JsonKeyPatch = {
    set?: Record<string, unknown>;
    remove?: string[];
    expect?: Record<string, Record<string, unknown>>;
    merge?: Record<string, Record<string, unknown>>;
  };
  export function patchStoreSettings(
    sql: SqlRunner,
    meta: Meta,
    storeId: string,
    input: { fields?: Record<string, unknown>; json?: Record<string, JsonKeyPatch> }
  ): { profile: string[]; config: string[]; directoryOnly: string[] };
  export function casStoreFields(
    sql: SqlRunner,
    meta: Meta,
    storeId: string,
    input: { expect: Record<string, unknown>; set: Record<string, unknown> }
  ): { written: string[]; stale: string[]; directoryOnly: string[] };
  export function bootstrapStoreRows(
    sql: SqlRunner,
    meta: Meta,
    storeId: string,
    input: {
      identity: { name: string; slug: string; ownerId: string };
      fields: Record<string, unknown>;
      vat?: { id: string; name: string; nameAr: string; rate: number };
      cod?: { id: string; name: string; nameAr: string; currency: string };
    }
  ): { profile: string[]; config: string[]; directoryOnly: string[] };
  export type StockAnswer =
    | { ok: true; json: string }
    | { ok: false; code: string; status: number; message: string };
  export function answerStockOp(
    db: SyncSql,
    storeId: string,
    op: string,
    argsJson: string,
    key?: string
  ): StockAnswer;
  export function ensureStockOpsSchema(db: SyncSql): void;
  export type MoneyAnswer =
    | { ok: true; json: string }
    | { ok: false; code: string; status: number; message: string };
  export function answerMoneyOp(
    db: SyncSql,
    storeId: string,
    op: string,
    argsJson: string,
    key?: string
  ): MoneyAnswer;
  export function ensureMoneyOpsSchema(db: SyncSql): void;
  export function holdBooksTriggers(sql: { exec(q: string): unknown }, hold: boolean): void;
  export function nextBooksDue(db: SyncSql): number | null;
  export function claimBooksDue(
    db: SyncSql,
    now?: number
  ): { orderId: string; attempts: number } | null;
  export function settleBooksDue(
    db: SyncSql,
    storeId: string,
    orderId: string,
    now?: number
  ): { ok: boolean; code?: string; error?: unknown };
  export type MoneyOpName = string;
  export const MONEY_OP_NAMES: readonly MoneyOpName[];
  export type StockOpName = string;
  export const STOCK_OP_NAMES: readonly StockOpName[];
  export const DO_PROCS: Record<string, unknown>;
  export const PROC_MODEL: string;
  export const DO_WRITABLE_MODELS: ReadonlySet<string>;
  export function createDoClient(send: DoTransport, mutate?: DoMutateTransport): StoreReadClient;
  /** Prisma-shaped read client of one store's Durable Object. Delegates are typed loosely: callers narrow. */
  export type StoreReadClient = Record<
    string,
    Record<ReadOp, (args?: Record<string, unknown>) => PromiseLike<any>>
  > & {
    $transaction(
      reads: PromiseLike<unknown>[],
      opts?: { idempotencyKey?: string }
    ): Promise<unknown[]>;
  };
  /** The mark of an unfinished backup restore (do/restore-marker.ts). */
  interface MarkerSql {
    exec(query: string, ...bindings: unknown[]): { toArray(): Array<Record<string, unknown>> };
  }
  export function unfinishedRestore(sql: MarkerSql): { withAuth: boolean } | undefined;
  export function markRestoreUnfinished(sql: MarkerSql, withAuth: boolean): void;
  export function clearUnfinishedRestore(sql: MarkerSql): void;
  export function lowerGoldReprice(sql: MarkerSql): void;
}
