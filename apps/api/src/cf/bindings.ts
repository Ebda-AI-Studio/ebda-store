// Cloudflare bindings, as the API sees them (R-EBDA-001).
//
// Declared structurally (not with @cloudflare/workers-types): the API package
// compiles against @types/node, and the two global type sets conflict. Only the
// methods the API calls are listed.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(opts?: {
    prefix?: string;
    cursor?: string;
    limit?: number;
  }): Promise<{ keys: Array<{ name: string }>; list_complete: boolean; cursor?: string }>;
}

export interface DurableObjectStubLike {
  [method: string]: (...args: never[]) => Promise<unknown>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown, options?: { locationHint?: string }): DurableObjectStubLike;
}

export interface QueueProducerLike {
  send(message: unknown, opts?: { contentType?: string; delaySeconds?: number }): Promise<void>;
  sendBatch?(messages: Array<{ body: unknown; delaySeconds?: number }>): Promise<void>;
}

export interface ServiceBindingLike {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export interface RateLimitBindingLike {
  limit(opts: { key: string }): Promise<{ success: boolean }>;
}

export interface AiBindingLike {
  /** `options.signal` cancels the call (workers-types `AiOptions.signal`). */
  run(
    model: string,
    input: Record<string, unknown>,
    options?: { signal?: AbortSignal }
  ): Promise<unknown>;
}

export interface WorkflowBindingLike {
  /** Throws when an instance with this id already exists. */
  create(opts: {
    id: string;
    params: unknown;
    /** Required, so a start that forgets it does not compile. */
    retention: { successRetention: `${number} days`; errorRetention: `${number} days` };
  }): Promise<{ id: string }>;
}

export interface EmailBindingLike {
  send(message: {
    from: string | { email: string; name?: string };
    to: string | string[];
    subject: string;
    html?: string;
    text?: string;
    replyTo?: string;
    headers?: Record<string, string>;
  }): Promise<{ messageId: string }>;
}

/** RPC surface of the shared identity service (apps/accounts/src/index.ts `Accounts`). */
export interface AccountsRpc {
  isRevoked?(sid: string): Promise<boolean>;
  revokeSession?(sid: string, reason: string): Promise<void>;
  revokeUser?(userId: string, reason: string): Promise<void>;
  setStatus?(
    userId: string,
    status: 'active' | 'inactive' | 'suspended',
    reason: string
  ): Promise<void>;
  /** Edit name / phone of a non-customer account (apps/accounts `updateProfile`); never the e-mail, and a super_admin target only by that user. */
  updateProfile?(
    userId: string,
    input: { firstName?: string; lastName?: string; phone?: string | null },
    reason?: string,
    actorId?: string
  ): Promise<{ ok: true } | { ok: false; code: 'NOT_FOUND' | 'FORBIDDEN_TARGET' }>;
  getAccountState?(userId: string): Promise<AccountState | null>;
  /** Platform-admin invariant (Ruling ID-20): active super_admins, and those that can act (verified + second factor). */
  superAdminSummary?(): Promise<{ active: number; ready: number }>;
  /** Display facts for up to 100 accounts in one call (apps/accounts `getAccountsBrief`). */
  getAccountsBrief?(userIds: string[]): Promise<AccountBrief[]>;
  resendVerification?(email: string): Promise<void>;
  /** Store deletion: remove the store's integrator clients, secrets and trail (idempotent). */
  deleteStoreClients?(storeId: string): Promise<{ clients: number }>;
  eraseUser?(userId: string, requestId?: string): Promise<{ erased: boolean; remaining: number }>;
  exportUser?(userId: string): Promise<Record<string, unknown[]>>;
  setRole?(
    userId: string,
    role: 'store_admin' | 'staff',
    reason: string,
    ifCurrentRole?: 'store_admin' | 'staff'
  ): Promise<boolean>;
  inviteUser?(input: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    role: 'store_admin' | 'staff';
    language?: 'en' | 'ar';
    storeName?: string;
  }): Promise<
    | { id: string; created: true }
    | { id: string; created: false; emailVerified: boolean; role: AccountState['role'] }
  >;
  forgotPassword?(email: string): Promise<void>;
  /** Live admin-namespace account id for an address, null when none (apps/accounts `accountIdByEmail`). */
  accountIdByEmail?(email: string): Promise<string | null>;
  createUser?(input: {
    id?: string;
    email: string;
    password: string;
    firstName: string;
    lastName: string;
    phone?: string;
    language?: 'en' | 'ar';
  }): Promise<{ id: string } | null>;
}

export interface AccountBrief {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: 'active' | 'inactive' | 'suspended';
  role: 'customer' | 'store_admin' | 'super_admin' | 'staff';
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AccountState {
  id: string;
  email: string;
  emailVerified: boolean;
  mfaEnabled: boolean;
  /** Added with AUTH-PASSKEY-1; absent from an older identity deployment (the staff gate then trusts `mfaEnabled` alone). */
  hasPasskey?: boolean;
  mfaEnrolledAt: string | null;
  status: 'active' | 'inactive' | 'suspended';
  role: 'customer' | 'store_admin' | 'super_admin' | 'staff';
  firstName: string;
  lastName: string;
  phone: string | null;
  language: string;
}

/** R2 bucket, as the CI sink uses it (conditional put returns null when the precondition fails). */
export interface R2BucketCasLike {
  get(
    key: string
  ): Promise<{ text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer>; etag: string } | null>;
  put(
    key: string,
    value: string | Uint8Array,
    opts?: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } }
  ): Promise<unknown | null>;
}

/** Analytics Engine dataset binding. */
export interface AnalyticsEngineLike {
  writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void;
}

export interface CfBindings {
  /** Public caches (store/product payloads). Eventual consistency is fine for these. */
  KV_CACHE?: KVNamespaceLike;
  /** Strong-consistency state: token denylist, tv, lockout / MFA counters, auth limits. */
  AUTH_STATE?: DurableObjectNamespaceLike;
  PREMIUM_AI_BUDGET?: DurableObjectNamespaceLike;
  /** One Durable Object per store (admin realtime, WebSocket hibernation). */
  STORE_REALTIME?: DurableObjectNamespaceLike;
  /** One SQLite Durable Object per store (Phase 0 spike, flag-gated: lib/store-backend.ts). */
  STORE_DO?: DurableObjectNamespaceLike;
  /**
   * Vectorize index of the product vectors of stores on their Durable Object (1024 dims, cosine, namespace = store id), bound as
   * `PRODUCT_VECTORS` in wrangler.jsonc (Ruling CF-VEC-1). Optional in the type so a missing binding fails soft: the DO product indexer
   * skips loudly and the storefront search falls back to the keyword leg.
   */
  PRODUCT_VECTORS?: import('@ebda-src/repo').VectorizeLike;
  /** D1 `ebda-platform` (task 2.4): `stores.storage_backend`, the per-store backend switch (lib/store-backend.ts). */
  PLATFORM_DB?: import('../lib/store-backend').PlatformD1Like;
  /** R2 bucket for StoreDO backups (prefix store-do-backups/). */
  STORE_BACKUPS?: unknown;
  /** Store -> Ebda Chat events (contract 2026-10-24): lib/wa/events.ts. */
  WA_EVENTS_QUEUE?: QueueProducerLike;
  /** Cloudflare Email Service `send_email` binding (G6): every outbound email (services/mail-transport.ts). */
  EMAIL?: EmailBindingLike;
  /** Background jobs (G5): Workflows binding, the jobs Queue and the concurrency/debounce gate DO. */
  JOBS_WORKFLOW?: WorkflowBindingLike;
  JOBS_QUEUE?: QueueProducerLike;
  JOB_GATE?: DurableObjectNamespaceLike;
  /** One SQLite Durable Object per store: its recurring jobs as an alarm (src/cf/store-schedule.ts). */
  STORE_SCHEDULE?: DurableObjectNamespaceLike;
  /** Customer Intelligence capture (lib/ci): events in, R2 `ebda-ci` + Analytics Engine out. */
  CI_EVENTS_QUEUE?: QueueProducerLike;
  CI_BUCKET?: R2BucketCasLike;
  CI_OUTCOMES?: AnalyticsEngineLike;
  /** Per-route request counters, dataset `ebda_request_budget` (lib/request-budget.ts, NEON-ZERO 9.2). */
  REQUEST_BUDGET?: AnalyticsEngineLike;
  EMAIL_QUEUE?: QueueProducerLike;
  SMS_QUEUE?: QueueProducerLike;
  /** Coarse per-IP flood guard in front of Express (Workers Rate Limiting binding). */
  RATE_LIMITER?: RateLimitBindingLike;
  /** Anonymous public READS only: per-IP, 300 / 60 s per location (see middleware/public-read-limit.ts). */
  PUBLIC_IP_LIMITER?: RateLimitBindingLike;
  /** Anonymous public READS only: per-tenant, 6000 / 60 s per location. */
  PUBLIC_TENANT_LIMITER?: RateLimitBindingLike;
  /** `GET /public/store/resolve` only (middleware/store-resolve-native.ts): per shopper IP, 30 / 60 s per location. */
  STORE_RESOLVE_LIMITER?: RateLimitBindingLike;
  /** `GET /public/store/resolve` only: unknown-store answers per shopper IP, 20 / 60 s per location, counted on the 404 path. */
  STORE_MISS_LIMITER?: RateLimitBindingLike;
  /** Inbound webhook floods (middleware/webhook-native-limit.ts, COST-LIMITS-1216): per source IP per location. Payment gateways 600 / 60 s, billing 300, alert bridge 120. */
  WEBHOOK_PAYMENT_LIMITER?: RateLimitBindingLike;
  WEBHOOK_BILLING_LIMITER?: RateLimitBindingLike;
  WEBHOOK_ALERT_LIMITER?: RateLimitBindingLike;
  CF_VERSION_METADATA?: { id?: string; tag?: string };
  /** Service Binding to the storefront Worker (ebda-web): cache purge without a public host. */
  STOREFRONT?: ServiceBindingLike;
  /** Service Binding to the shared identity service (ebda-accounts): JWKS over fetch, `isRevoked`/`revokeUser` over RPC. */
  ACCOUNTS?: ServiceBindingLike & AccountsRpc;
  /** Workers AI (search embeddings, bge-m3). Always remote, also in `wrangler dev`. */
  AI?: AiBindingLike;
  [name: string]: unknown;
}

let current: CfBindings | undefined;

/**
 * The Worker's `env`. The bindings are not request-scoped I/O (a KV namespace or a
 * Durable Object namespace may be used from any request), so the first fetch /
 * queue / scheduled call records it for the whole isolate.
 */
export function setCfBindings(env: CfBindings): void {
  current = env;
}

/** The Worker's bindings, or undefined outside a Worker (Node, vitest unit tests). */
export function cfBindings(): CfBindings | undefined {
  return current;
}

/** Test seam: forget the recorded bindings. */
export function clearCfBindings(): void {
  current = undefined;
}

// `ctx.waitUntil` IS request-scoped, so it travels on AsyncLocalStorage.
const waitUntilStore = new AsyncLocalStorage<(p: Promise<unknown>) => void>();

export function runWithWaitUntil<T>(waitUntil: (p: Promise<unknown>) => void, fn: () => T): T {
  return waitUntilStore.run(waitUntil, fn);
}

/**
 * Keep `p` alive past the response (Workers: `ctx.waitUntil`, 30 s grace). Outside a
 * Worker request the promise simply runs detached, as it always did on Node.
 */
export function cfWaitUntil(p: Promise<unknown>): void {
  const w = waitUntilStore.getStore();
  if (w) w(p.catch(() => undefined));
  else void p.catch(() => undefined);
}
