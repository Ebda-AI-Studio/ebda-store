import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { existsSync, readdirSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import webpush from 'web-push';
import { fileURLToPath } from 'node:url';
import { outboundGuard } from './workers-test/fixtures/workers-outbound';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

const BUNDLE = here('./dist-cf/worker.js');
if (!existsSync(BUNDLE)) {
  throw new Error(
    'dist-cf/worker.js is missing: run `npm run -w apps/api cf:dry-run` first (cf:test does)'
  );
}

// Throwaway keys generated per run (never real secrets): with them set, the config-gated branches (web push, OneSignal) EXECUTE in the
// route sweep instead of answering "not configured" before any store read (GET /admin/stores/:id/push/status hid a bare Prisma call
// behind `isConfigured()` and 500ed in production, 2026-11-24).
const sweepVapid = webpush.generateVAPIDKeys();

// Row 4062 (workers-test/recorded-query-plans.test.ts): the entry of `api-zone`. Its StoreDO keeps every single read it is
// sent, so the test can ask SQLite how it answers the real routes' own statements. Everything else passes through.
const SQL_RECORDER = `
import * as api from './worker.js';
export * from './worker.js';
export default api.default;
export class StoreDO extends api.StoreDO {
  #reads;
  #exec;
  constructor(ctx, env) {
    const sql = ctx.storage.sql;
    const exec = sql.exec.bind(sql);
    const reads = new Map();
    // a runtime that refuses the patch must not break the other api-zone tests: then nothing is recorded, and only that test fails
    try {
      sql.exec = (query, ...params) => {
        if (/^\\s*(select|with)\\b/i.test(query) && !/;\\s*\\S/.test(query)) reads.set(query, params);
        return exec(query, ...params);
      };
    } catch {}
    super(ctx, env);
    this.#reads = reads;
    this.#exec = exec;
  }
  forgetReads() {
    this.#reads.clear();
  }
  readPlans() {
    return [...this.#reads].map(([query, params]) => ({
      query,
      plan: this.#exec('EXPLAIN QUERY PLAN ' + query, ...params).toArray().map(row => String(row.detail)),
    }));
  }
  seedRows(statements) {
    for (const statement of statements) this.#exec(statement);
  }
  dropIndexesOf(table) {
    const found = this.#exec("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL", table);
    for (const { name } of found.toArray()) this.#exec('DROP INDEX "' + name + '"');
  }
}
`;

const apiVars = {
  VAPID_PUBLIC_KEY: sweepVapid.publicKey,
  VAPID_PRIVATE_KEY: sweepVapid.privateKey,
  VAPID_SUBJECT: 'mailto:sweep@example.invalid',
  ONESIGNAL_APP_ID: '00000000-0000-4000-8000-000000000001',
  ONESIGNAL_REST_API_KEY: 'sweep-fake-onesignal-rest-key',
  ONESIGNAL_ADMIN_APP_ID: '00000000-0000-4000-8000-000000000002',
  ONESIGNAL_ADMIN_REST_API_KEY: 'sweep-fake-onesignal-admin-key',
  NODE_ENV: 'development',
  // Ruling CONSENT-ADMIN-1: the owner consent gate answers 403 on a write by an owner with no acceptance record; these suites seed
  // owners straight into the stores, so they run with the gate off. The gate's own behaviour: tests/unit/owner-consent-gate.test.ts.
  OWNER_CONSENT_GATE: '0',
  JWT_SECRET: 'workers-test-jwt-secret-0123456789abcdef',
  SUITE_BUYER_KEY_SECRET: 'workers-test-suite-buyer-key-secret-0123456789',
  ORDER_STATUS_LINK_SECRET: 'workers-test-order-status-link-secret-0123456789',
  ENCRYPTION_KEY: '0000000000000000000000000000000000000000000000000000000000000000',
  TAP_API_KEY: 'k',
  TAP_SECRET_KEY: 's',
  TAP_WEBHOOK_SECRET: 'dev-only-tap-webhook-secret',
  BUILD_COMMIT_SHA: 'test-sha',
  // configured so the route sweep measures the routes, not the "not configured" 503 of the alert bridge
  ALERTS_WEBHOOK_TOKEN: 'workers-test-alerts-token',
  WEB_URL: 'http://localhost:3000',
  ADMIN_URL: 'http://localhost:3001',
  API_URL: 'http://localhost:8787',
  TRUST_PROXY_HOPS: '1',
  // The dev-only POST /__dev/create-store route (src/worker.ts); never set in wrangler.jsonc.
  DEV_STATS: '1',
  // merchant-signup.test.ts posts a signup right after minting the form token (the default floor is 3 s).
  SIGNUP_MIN_FILL_MS: '0',
  // merchant-journey.test.ts: the onboarding billing step chooses InstaPay (unset = the option is refused, fail closed).
  EBDA_INSTAPAY_HANDLE: 'ebda@instapay',
  // instapay-auto-confirm-d1.test.ts: the HMAC secret of the brain's signed not-received tap (>= 16 chars)
  INSTAPAY_BRIDGE_SECRET: 'workers-test-instapay-bridge-secret',
  // the brain's notify URL (answered by the gateway stub, never the internet); with the secret, the dedupe D1 and the handle it makes auto-confirm "ready"
  BRAIN_BRIDGE_URL: 'https://brain-stub.test/api/instapay/notify',
  // The cutover target state (Ruling NZ-PG-8): background jobs follow each store's D1 backend flag, so a cron run hides the DO
  // stores from a sweep that is not ported and their alarms own the ported ones. The cron-tick group asserts no job reaches Postgres.
  JOBS_ON_DO: '1',
  // N-18: a store created on D1 + its DO (lib/store-create-do.ts); the pg-unreachable test creates one with Postgres dead.
  STORE_CREATE_ON_DO: '1',
  // StoreDO spike (lib/store-backend.ts): one flagged id + the operator seed secret.
  STORE_DO_ENABLED_IDS: 'spike-store-1',
  STORE_DO_SEED_TOKEN: 'workers-test-seed-token',
  // Ruling DEMO-SEED-DO-1: the demo-home operator channel (routes/demo-home.routes.ts); workers-test/demo-home.test.ts.
  DEMO_SEED_TOKEN: 'workers-test-demo-seed-token-0123456789',
  // Ruling NZ-MONEY-2: the index-retry alarm floor (30 s in production), short so money-path.test.ts watches a retry drain.
  STORE_DO_INDEX_RETRY_MS: '500',
  // Ruling DO-BUDGET-2: the storefront HMAC secret (workers-test/public-do-calls.test.ts signs a render with it).
  REVALIDATE_SECRET: 'workers-test-revalidate-secret',
  // The alerts webhook bridge fails closed without a token; a sweep request carries none, so it answers 401, not 503.
  ALERTS_WEBHOOK_TOKEN: 'workers-test-alerts-token',
};

// The identity service's ES256 signing key for this run (merchant-journey.test.ts signs a real `aud=store` access token with
// the private half; the accounts stub serves the public half as its JWKS, so the API verifies it exactly as in production).
const ACCOUNTS_TEST_KID = 'workers-test-accounts-key';
const accountsKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ACCOUNTS_PUBLIC_JWK = {
  ...accountsKeys.publicKey.export({ format: 'jwk' }),
  kid: ACCOUNTS_TEST_KID,
  alg: 'ES256',
  use: 'sig',
};
const ACCOUNTS_PRIVATE_JWK = {
  ...accountsKeys.privateKey.export({ format: 'jwk' }),
  kid: ACCOUNTS_TEST_KID,
};

// Two workers in one Miniflare: the BUILT API Worker (`npm run cf:dry-run`: wrangler's esbuild bundle with
// the alias block applied, i.e. exactly what would be deployed) loaded from disk, and the vitest test
// worker, which reaches it through the `API` service binding and shares its Durable Objects / KV by
// binding them with `scriptName: 'api'`. The bundle is never sent through Vite (an 11 MB module cannot
// travel over the pool's websocket, and 143k lines of Express / Prisma CJS should not be re-transformed).
export default defineConfig(async () => {
  // D1 `ebda-platform` (task 2.4): the REAL cf-schema platform migrations, applied by the test, shared by both workers.
  const platformMigrations = await readD1Migrations(
    here('../../packages/cf-schema/migrations/platform')
  );
  return {
    plugins: [
      cloudflareTest({
        main: here('./workers-test/entry.ts'),
        miniflare: {
          compatibilityDate: '2026-08-01',
          compatibilityFlags: ['nodejs_compat'],
          // Every Worker here goes out through `gateway-stub`, so what a TEST file fetches is blocked like what the API fetches.
          outboundService: 'gateway-stub',
          bindings: {
            // No Postgres in the Worker (NEON-ZERO N-17): the DB-backed describes are permanently skipped.
            E2E_DB: '0',
            TEST_PLATFORM_MIGRATIONS: platformMigrations,
            // route-sweep.test.ts: the host env does not reach workerd's process.env, so the switches travel as bindings
            // strict by default (CI never set it, so a 5xx or a Postgres reach never failed a build); SWEEP_STRICT=0 measures without failing
            SWEEP_STRICT: process.env.SWEEP_STRICT ?? '1',
            SWEEP_FILTER: process.env.SWEEP_FILTER ?? '',
            ...apiVars,
            TEST_ACCOUNTS_PRIVATE_JWK: JSON.stringify(ACCOUNTS_PRIVATE_JWK),
          },
          d1Databases: { PLATFORM_DB: 'platform-db', INSTAPAY_DEDUPE_DB: 'instapay-dedupe-db' },
          serviceBindings: {
            API: 'api',
            API_ZONE: 'api-zone',
            S3_STUB: 'gateway-stub',
            ACCOUNTS_STUB: 'accounts-stub',
            MAILBOX: 'mailbox',
          },
          durableObjects: {
            // Defined in the test worker itself (workers-test/entry.ts): runDurableObjectAlarm needs that.
            TEST_SCHEDULE: { className: 'TestSchedule', useSQLite: true },
            AUTH_STATE: { className: 'AuthState', scriptName: 'api', useSQLite: true },
            STORE_REALTIME: { className: 'StoreRealtime', scriptName: 'api', useSQLite: true },
            STORE_DO: { className: 'StoreDO', scriptName: 'api', useSQLite: true },
            JOB_GATE: { className: 'JobGate', scriptName: 'api', useSQLite: true },
            STORE_SCHEDULE: { className: 'StoreSchedule', scriptName: 'api', useSQLite: true },
            // the recording StoreDO of `api-zone` (recorded-query-plans.test.ts)
            STORE_DO_ZONE: { className: 'StoreDO', scriptName: 'api-zone', useSQLite: true },
          },
          kvNamespaces: { KV_CACHE: 'kv-cache' },
          // the same bucket the API Worker's backup sweep writes (route-sweep.test.ts reads its report)
          r2Buckets: { STORE_BACKUPS: 'store-backups' },
          // Background jobs (G5): the Workflow class and the gate DO live in the built `api` Worker.
          workflows: {
            JOBS_WORKFLOW: { name: 'ebda-jobs', className: 'JobWorkflow', scriptName: 'api' },
          },
          queueProducers: {
            EMAIL_QUEUE: { queueName: 'ebda-email' },
            EMAIL_DLQ: { queueName: 'ebda-email-dlq' },
          },
          workers: [
            {
              // The mail provider (the EMAIL binding), the only replaced part of the mail path. It takes mail for
              // '@owners.example.com' (workers-test/owner-new-order-mail.test.ts) and keeps it; GET /?to= lists it. Any other address
              // fails as it did without a binding, so a test that watches the dead-letter list is unchanged.
              // In the address: 'failonce' = the first send of a mail fails, 'dead' = every send fails, 'hang' = the first send hangs 15 s.
              name: 'mailbox',
              modules: true,
              compatibilityDate: '2026-08-01',
              outboundService: 'gateway-stub',
              script: `
                import { WorkerEntrypoint } from 'cloudflare:workers';
                const mails = [];
                const tries = new Map();
                export default class extends WorkerEntrypoint {
                  async fetch(request) {
                    const to = new URL(request.url).searchParams.get('to');
                    return Response.json({ mails: mails.filter(m => m.to === to), tries: [...tries].filter(([k]) => k.startsWith(to + ' ')).map(([, n]) => n) });
                  }
                  async send(m) {
                    const to = String(m.to);
                    if (!to.endsWith('@owners.example.com')) throw new Error('EMAIL send_email binding missing');
                    const key = to + ' ' + m.subject;
                    const n = (tries.get(key) ?? 0) + 1;
                    tries.set(key, n);
                    if (to.includes('dead') || (to.includes('failonce') && n === 1)) throw new Error('provider down');
                    if (to.includes('hang') && n === 1) {
                      await new Promise(r => setTimeout(r, 15000));
                      throw new Error('provider timed out');
                    }
                    mails.push({ to, subject: m.subject, html: m.html });
                    return { messageId: crypto.randomUUID() };
                  }
                }`,
            },
            {
              name: 'accounts-stub',
              modules: true,
              compatibilityDate: '2026-08-01',
              outboundService: 'gateway-stub',
              script: `
                import { WorkerEntrypoint } from 'cloudflare:workers';
                // Sessions ended through revokeSession, for sids carrying 'revocable-' only (workers-test/identity-revoke-instant.test.ts),
                // so no other test's shared sid can ever be revoked by accident.
                const revoked = new Set();
                const held = new Set();
                const failing = new Map();
                const unconfirmed = new Set();
                export default class extends WorkerEntrypoint {
                  // workers-test/owner-new-order-mail.test.ts: the next n state reads of this account fail (identity outage)
                  async failNextStates(id, n) { failing.set(id, n); }
                  async unconfirm(id) { unconfirmed.add(id); }
                  async getAccountState(id) {
                    const left = failing.get(id) ?? 0;
                    if (left > 0) { failing.set(id, left - 1); throw new Error('identity down'); }
                    // 'mailowner-' accounts have an address that can receive mail ('.invalid' ones are dropped before the provider)
                    if (String(id).startsWith('mailowner-'))
                      return { id, email: id + '@owners.example.com', emailVerified: !unconfirmed.has(id), mfaEnabled: false,
                        mfaEnrolledAt: null, status: 'active', role: 'store_admin', firstName: 'T', lastName: 'T', phone: null, language: 'ar' };
                    if (String(id).startsWith('statefail-')) throw new TypeError('upstream text that must stay inside'); // identity-unavailable.test.ts
                    // the first read of a 'heldstate-' account takes 1.5 s (identity-cancelled-request.test.ts)
                    if (String(id).startsWith('heldstate-') && !held.has(id)) { held.add(id); await new Promise(r => setTimeout(r, 1500)); }
                    // workers-test/impersonate-route.test.ts (that route takes uuids only): a shopper has no identity account,
                    // '5afe0000-' is a super admin, '50500ff0-' a suspended merchant
                    if (String(id).startsWith('c0c0c0c0-')) return null;
                    if (String(id).startsWith('5afe0000-') || String(id).startsWith('50500ff0-'))
                      return { id, email: id + '@exit-test.invalid', emailVerified: true, mfaEnabled: false, mfaEnrolledAt: null,
                        status: String(id).startsWith('5afe') ? 'active' : 'suspended', role: String(id).startsWith('5afe') ? 'super_admin' : 'store_admin',
                        firstName: 'T', lastName: 'T', phone: null, language: 'en' };
                    return { id, email: id + '@exit-test.invalid', emailVerified: true, mfaEnabled: id.startsWith('super-'),
                      mfaEnrolledAt: null, status: 'active', role: id.startsWith('super-') ? 'super_admin' : id.startsWith('role-staff-') ? 'staff' : 'store_admin',
                      firstName: 'T', lastName: 'T', phone: id.startsWith('phoned-') ? '+201001234567' : null, language: 'en' };
                  }
                  async getAccountsBrief(ids) {
                    // 'role-staff-' ids are staff members and 'nouser-' ids have no account (workers-test/admin-user-edit-role.test.ts)
                    return ids.filter(id => !id.startsWith('nouser-')).map(id => ({ id, email: id + '@exit-test.invalid', firstName: 'T', lastName: 'T', status: 'active',
                      role: id.startsWith('super-') || id.startsWith('00000000-0000-4000-8000-0000000000aa') ? 'super_admin' : id.startsWith('role-staff-') ? 'staff' : 'store_admin', lastLoginAt: null, createdAt: new Date(0).toISOString() }));
                  }
                  async isRevoked(sid) { return revoked.has(String(sid)); }
                  async revokeSession(sid) { if (String(sid).includes('revocable-')) revoked.add(String(sid)); }
                  async revokeUser(id) { if (String(id).startsWith('revokefail-')) throw new Error('identity unavailable'); }
                  async setStatus(id) { if (String(id).startsWith('statusfail-')) throw new Error('identity unavailable'); }
                  async setRole() { return true; }
                  async createUser(i) { return { id: i.id }; }
                  // as the real inviteFor: an address that already has an account answers THAT account (created: false). Here an
                  // account's address is '<id>@exit-test.invalid' (getAccountState above), so a uuid local part is an existing one.
                  async inviteUser(i) {
                    const m = /^([0-9a-f-]{36})@exit-test\.invalid$/.exec(i.email) ?? /^(mailowner-.+)@owners\.example\.com$/.exec(i.email);
                    return m ? { id: m[1], created: false } : { id: i.id, created: true };
                  }
                  async updateProfile(id, _i, _r, actor) {
                    // an id with this prefix is a super_admin: only that user may edit it (security tests of the admin user edit)
                    if (id.startsWith('00000000-0000-4000-8000-0000000000aa') && actor !== id) return { ok: false, code: 'FORBIDDEN_TARGET' };
                    if (id.startsWith('nouser-')) return { ok: false, code: 'NOT_FOUND' };
                    return { ok: true };
                  }
                  async deleteStoreClients() { return { clients: 0 }; }
                  async eraseUser() { return { erased: true, remaining: 0 }; }
                  async exportUser() { return {}; }
                  async fetch() { return new Response(JSON.stringify({ keys: [${JSON.stringify(ACCOUNTS_PUBLIC_JWK)}] }), { headers: { 'content-type': 'application/json' } }); }
                }`,
            },
            {
              // The payment gateways, as the API Worker's outbound fetch sees them (workers-test/money-path.test.ts). Kashier's
              // transaction-details read (confirm-before-apply, PROVIDERS-17) answers SUCCESS for the id asked, a Fawry charge
              // answers a fresh reference number; any other call to a
              // gateway host is a 503 outage. Nothing here reaches the internet: what this worker does not answer itself goes to
              // `outboundGuard` (workers-test/fixtures), which records it and fails the test.
              name: 'gateway-stub',
              modules: true,
              compatibilityDate: '2026-08-01',
              outboundService: outboundGuard,
              script: `
                // An S3-compatible endpoint (R2) answering with the REAL XML shapes (workers-test/s3-xml.test.ts). Bucket 'broken'
                // answers the XML error body of a failed call. GET /__calls reports what the API Worker sent.
                const calls = [];
                const telegram = [];
                const purges = [];
                let purgeMode = 'ok';
                const XML = { headers: { 'content-type': 'application/xml' } };
                async function s3(request, u) {
                  if (u.pathname === '/__calls') return Response.json(calls);
                  const bucket = u.pathname.split('/')[1];
                  calls.push(request.method + ' ' + u.pathname + u.search);
                  if (bucket === 'broken') return new Response('<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist</Message><RequestId>r1</RequestId></Error>', { status: 404, ...XML });
                  if (request.method === 'POST' && u.searchParams.has('delete')) {
                    const asked = [...(await request.text()).matchAll(/<Key>([^<]+)<\\/Key>/g)].map(m => m[1]);
                    return new Response('<?xml version="1.0" encoding="UTF-8"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' + asked.map(k => '<Deleted><Key>' + k + '</Key></Deleted>').join('') + '</DeleteResult>', XML);
                  }
                  if (request.method === 'GET' && u.searchParams.get('list-type') === '2') {
                    const prefix = u.searchParams.get('prefix') || '';
                    const old = '2020-01-01T00:00:00.000Z';
                    if (u.searchParams.get('delimiter') === '/')
                      return new Response('<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>' + bucket + '</Name><Prefix>stores/</Prefix><KeyCount>1</KeyCount><MaxKeys>1000</MaxKeys><Delimiter>/</Delimiter><IsTruncated>false</IsTruncated><CommonPrefixes><Prefix>stores/s1/</Prefix></CommonPrefixes></ListBucketResult>', XML);
                    return new Response('<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>' + bucket + '</Name><Prefix>' + prefix + '</Prefix><KeyCount>2</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated><Contents><Key>stores/s1/catalogimport-a/old.xlsx</Key><LastModified>' + old + '</LastModified><ETag>&quot;e1&quot;</ETag><Size>10</Size><StorageClass>STANDARD</StorageClass></Contents><Contents><Key>stores/s1/catalogimport-a/old &amp; 2.xlsx</Key><LastModified>' + old + '</LastModified><ETag>&quot;e2&quot;</ETag><Size>20</Size><StorageClass>STANDARD</StorageClass></Contents></ListBucketResult>', XML);
                  }
                  return new Response('', { status: 200 });
                }
                const GATEWAYS = /(^|\\.)(kashier\\.io|paymob\\.com|fawrystaging\\.com|atfawry\\.com)$/;
                export default {
                  async fetch(request) {
                    const u = new URL(request.url);
                    // The alert sender (workers-test/provider-admin-enable-d1.test.ts): every Telegram sendMessage the API Worker makes is
                    // recorded and answered ok; GET https://s3-stub.test/__telegram reports them (it never reaches the internet)
                    if (u.hostname === 'api.telegram.org') {
                      telegram.push(await request.text());
                      return Response.json({ ok: true, result: {} });
                    }
                    if (u.hostname === 's3-stub.test' && u.pathname === '/__telegram') return Response.json(telegram);
                    if (u.hostname === 'brain-stub.test') return Response.json({ ok: true });
                    if (u.hostname === 's3-stub.test') return s3(request, u);
                    // Shopify cloner (workers-test/shopify-import-routes.test.ts): DoH answers a public address for a reserved
                    // .test name only, and fake-shop.test is a made-up Shopify storefront (one EGP product, no real data).
                    if (u.hostname === 'cloudflare-dns.com') {
                      const n = u.searchParams.get('name') || '';
                      if (n.endsWith('.test'))
                        return Response.json({ Status: 0, Answer: u.searchParams.get('type') === 'A' ? [{ name: n, type: 1, TTL: 60, data: '93.184.216.34' }] : [] });
                    }
                    // A second made-up shop for the Workflow test: its first products.json answers 500 (the job pauses and the real
                    // Workflow resumes it), then one product with one image; images are a 1x1 PNG.
                    if (u.hostname === 'flow-shop.test') {
                      if (u.pathname === '/meta.json') return Response.json({ id: 777002, name: 'Flow Shop', currency: 'EGP', published_products_count: 1 });
                      if (u.pathname === '/products.json') {
                        if (!globalThis.flowShopFailed) { globalThis.flowShopFailed = true; return Response.json({ error: 'boom' }, { status: 500 }); }
                        const page = Number(u.searchParams.get('page'));
                        return Response.json({ products: page === 1 ? [{ id: 5001, title: 'Flow Item', handle: 'flow-item', body_html: '<p>x</p>', product_type: '', tags: [], options: [{ name: 'Title', position: 1, values: ['Default Title'] }], variants: [{ id: 50011, option1: 'Default Title', sku: '', price: '10.00', compare_at_price: null, grams: 0, available: true }], images: [{ id: 50012, src: 'https://cdn.flow-shop.test/a.png', position: 1, variant_ids: [] }] }] : [] });
                      }
                      return new Response('nf', { status: 404, headers: { 'content-type': 'text/html' } });
                    }
                    // A third made-up shop: 61 products without images, so one import needs more steps than one Workflow instance runs.
                    if (u.hostname === 'big-shop.test') {
                      if (u.pathname === '/meta.json') return Response.json({ id: 777003, name: 'Big Shop', currency: 'EGP', published_products_count: 61 });
                      if (u.pathname === '/products.json') {
                        const items = [];
                        if (Number(u.searchParams.get('page')) === 1)
                          for (let i = 0; i < 61; i++) items.push({ id: 6000 + i, title: 'Big Item ' + i, handle: 'big-item-' + i, body_html: '<p>x</p>', product_type: '', tags: [], options: [{ name: 'Title', position: 1, values: ['Default Title'] }], variants: [{ id: 60000 + i, option1: 'Default Title', sku: '', price: '10.00', compare_at_price: null, grams: 0, available: true }], images: [] });
                        return Response.json({ products: items });
                      }
                      return new Response('nf', { status: 404, headers: { 'content-type': 'text/html' } });
                    }
                    if (u.hostname === 'cdn.flow-shop.test') {
                      const b = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
                      return new Response(b, { headers: { 'content-type': 'image/png' } });
                    }
                    if (u.hostname === 'fake-shop.test') {
                      if (u.pathname === '/meta.json') return Response.json({ id: 777001, name: 'Made Up Shop', currency: 'EGP', published_products_count: 1 });
                      if (u.pathname === '/products.json') return Response.json({ products: [] });
                      return new Response('nf', { status: 404, headers: { 'content-type': 'text/html' } });
                    }
                    // The storefront's POST /api/revalidate as the API Worker's purge sees it (workers-test/pwa-switch-purge-d1.test.ts):
                    // records the tags of every purge, GET /__purges reports them, POST /__mode?m=fail makes the next purges answer 500.
                    if (u.hostname === 'storefront-stub.test') {
                      if (u.pathname === '/__purges') return Response.json(purges);
                      if (u.pathname === '/__mode') { purgeMode = u.searchParams.get('m') || 'ok'; return Response.json({ mode: purgeMode }); }
                      if (u.pathname === '/api/revalidate' && request.method === 'POST') {
                        const body = await request.json();
                        purges.push(body.tags);
                        return purgeMode === 'fail' ? new Response('', { status: 500 }) : Response.json({ ok: true });
                      }
                      return new Response('', { status: 404 });
                    }
                    // OneSignal (push): answered here with the refusal the real service gives a made-up key, in the same body shape, so no
                    // test reaches the internet (a real round trip took the CPU and the clock of the timing tests, 2026-12-08). Only OneSignal.
                    if (/(^|\\.)onesignal\\.com$/.test(u.hostname))
                      return Response.json({ errors: ["Access denied.  Please include an 'Authorization: ...' header with a valid API key (https://documentation.onesignal.com/docs/en/keys-and-ids#api-keys)."] }, { status: 401 });
                    // The gold rate feeds (route-sweep.test.ts calls the operator probe): every source answers as an outage.
                    if (['api.gold-api.com', 'open.er-api.com', 'cdn.jsdelivr.net', 'latest.currency-api.pages.dev'].includes(u.hostname))
                      return Response.json({ message: 'gold feed stub: down' }, { status: 503 });
                    // The Worker's own API_URL (above): nothing listens there in a test run, so it is refused as a dead host is.
                    if (u.host === 'localhost:8787') throw new TypeError('nothing listens on ' + u.host);
                    if (!GATEWAYS.test(u.hostname)) {
                      // a made-up target under a reserved name (bosta.test, brain.invalid) fails as a dead host does
                      if (u.hostname !== 'outbound-guard.invalid' && /\\.(test|example|invalid|localhost)$/.test(u.hostname))
                        throw new TypeError('dead test target: ' + u.hostname);
                      return fetch(request);
                    }
                    const m = u.pathname.match(/\\/v2\\/aggregator\\/transactions\\/([^/]+)$/);
                    if (m && u.hostname.endsWith('kashier.io')) {
                      const id = decodeURIComponent(m[1]);
                      return Response.json({ status: 'SUCCESS', body: { transactionId: id, status: 'SUCCESS', trxType: 'pay',
                        transactions: [{ transactionId: id, operation: 'pay', status: 'SUCCESS' }] } });
                    }
                    // The pay check's status question (order search): "paid", only for the references money-path.test.ts marks
                    // PC-; every other search stays the 503 outage below
                    const asked = u.searchParams.get('search') || '';
                    if (u.pathname === '/v3/payment/orders' && u.hostname.endsWith('kashier.io') && asked.startsWith('PC-'))
                      return Response.json({ data: [{ merchantOrderId: asked, status: 'CAPTURED' }] });
                    // Kashier Test connection (workers-test/provider-activation-d1.test.ts): a Secret key that starts with
                    // "reject" is refused, any other pair is accepted
                    if (u.pathname.endsWith('/v2/merchants/validate-credentials') && request.method === 'POST') {
                      const sent = await request.text();
                      return Response.json(sent.includes('"key":"reject') ? { valid: false } : { valid: true });
                    }
                    // Fawry PayAtFawry charge: a fresh reference number per call (a second call = a second live reference)
                    if (u.pathname.endsWith('/ECommerceWeb/Fawry/payments/charge') && request.method === 'POST')
                      return Response.json({ statusCode: 200, statusDescription: 'Operation done successfully',
                        referenceNumber: String(Math.floor(1e8 + Math.random() * 9e8)) });
                    return Response.json({ message: 'gateway stub: not answered' }, { status: 503 });
                  }
                }`,
            },
            // `api` is the production default (store zone flag OFF). `api-zone` is the SAME bundle with EBDA_STORE_ZONE_ENABLED=true: the
            // post-cutover Worker (Ruling DOMAINS-1130-B), used by the workers-test files that ask for API_ZONE (own DO namespaces, no
            // queue consumers). Its entry is SQL_RECORDER above, in front of the bundle.
            ...['api', 'api-zone'].map(name => ({
              name,
              outboundService: 'gateway-stub',
              modulesRoot: here('./dist-cf'),
              modules: [
                // the first module is the entry
                ...(name === 'api-zone'
                  ? [
                      {
                        type: 'ESModule' as const,
                        path: here('./dist-cf/sql-recorder.mjs'),
                        contents: SQL_RECORDER,
                      },
                    ]
                  : []),
                { type: 'ESModule', path: BUNDLE },
                ...readdirSync(here('./dist-cf'))
                  .filter(f => f.endsWith('.wasm'))
                  .map(f => ({ type: 'CompiledWasm' as const, path: here(`./dist-cf/${f}`) })),
                // the separate Worker modules the deploy uploads (wrangler `rules`, Rulings BUNDLE-BUDGET-7/10): without them
                // `import('./cf/modules/exceljs.cjs')` has nothing to load and the xlsx routes answer 500
                ...(existsSync(here('./dist-cf/cf/modules'))
                  ? readdirSync(here('./dist-cf/cf/modules')).flatMap(f =>
                      f.endsWith('.mjs') || f.endsWith('.cjs')
                        ? [
                            {
                              type: (f.endsWith('.cjs') ? 'CommonJS' : 'ESModule') as
                                | 'CommonJS'
                                | 'ESModule',
                              path: here(`./dist-cf/cf/modules/${f}`),
                            },
                          ]
                        : []
                    )
                  : []),
              ],
              compatibilityDate: '2026-08-01',
              compatibilityFlags: ['nodejs_compat'],
              bindings: {
                ...apiVars,
                // api-zone is the post-cutover Worker, which in production runs BILLING_PROVIDER=none (wrangler.jsonc: InstaPay
                // only), so workers-test/change-plan-card-disabled.test.ts reaches the card-off answer through it.
                ...(name === 'api-zone'
                  ? { EBDA_STORE_ZONE_ENABLED: 'true', BILLING_PROVIDER: 'none' }
                  : {}),
                // an S3-compatible endpoint answered by gateway-stub (workers-test/s3-xml.test.ts)
                STORAGE_ENDPOINT: 'https://s3-stub.test',
                STORAGE_ACCESS_KEY: 'k',
                STORAGE_SECRET_KEY: 's',
                STORAGE_BUCKET: 'uploads',
                STORAGE_PRIVATE_BUCKET: 'private',
                // the alert channel is configured so a P1 is really sent, to the recording stub above and nowhere else
                TELEGRAM_BOT_TOKEN: 'workers-test-bot-token',
                TELEGRAM_ALERT_CHAT_ID: '1',
                // the hourly check looks at orders older than this (10 min in production): 0.6 s, so a test need not wait
                // (owner-new-order-mail.test.ts, the only test that runs that check; the 10 min are in jobs-money-on-do.test.ts)
                STUCK_ORDER_NOTIFY_MINUTES: '0.01',
                // the storefront's purge endpoint, answered by gateway-stub (workers-test/pwa-switch-purge-d1.test.ts)
                STOREFRONT_REVALIDATE_URL: 'https://storefront-stub.test',
              },
              kvNamespaces: { KV_CACHE: 'kv-cache' },
              // Cloudflare Images, as deployed with EBDA_IMAGES_BINDING=true: upload variants (workers-test/merchant-journey.test.ts).
              ...(name === 'api' ? { images: { binding: 'IMAGES' } } : {}),
              // The private bucket of the nightly backup sweep (cf/ops/backup-sweep.ts, G8).
              r2Buckets: { STORE_BACKUPS: 'store-backups' },
              d1Databases: { PLATFORM_DB: 'platform-db', INSTAPAY_DEDUPE_DB: 'instapay-dedupe-db' },
              durableObjects: {
                AUTH_STATE: { className: 'AuthState', useSQLite: true },
                STORE_REALTIME: { className: 'StoreRealtime', useSQLite: true },
                STORE_DO: { className: 'StoreDO', useSQLite: true },
                JOB_GATE: { className: 'JobGate', useSQLite: true },
                STORE_SCHEDULE: { className: 'StoreSchedule', useSQLite: true },
              },
              workflows: {
                JOBS_WORKFLOW: {
                  name: name === 'api' ? 'ebda-jobs' : `ebda-jobs-${name}`,
                  className: 'JobWorkflow',
                },
              },
              // The identity service (Service Binding ACCOUNTS): the route sweep needs the account facts (MFA enrolled, active)
              // that the real one answers from D1 `ebda-identity`. A user named `super-*` is an enrolled platform admin.
              serviceBindings: { ACCOUNTS: 'accounts-stub', EMAIL: 'mailbox' },
              queueProducers: {
                EMAIL_QUEUE: { queueName: 'ebda-email' },
                SMS_QUEUE: { queueName: 'ebda-sms' },
                JOBS_QUEUE: { queueName: 'ebda-jobs' },
                // Store -> Ebda Chat events (lib/wa/events.ts throws without it, by design)
                WA_EVENTS_QUEUE: { queueName: 'ebda-wa-events' },
              },
              // The consumers of wrangler.jsonc, with the retry delay shortened so a test can watch a
              // message travel main queue -> retry -> dead-letter queue -> the replay list in seconds.
              ...(name === 'api'
                ? {
                    queueConsumers: {
                      'ebda-email': {
                        maxBatchSize: 1,
                        maxBatchTimeout: 0,
                        maxRetries: 1,
                        retryDelay: 1,
                        deadLetterQueue: 'ebda-email-dlq',
                      },
                      'ebda-email-dlq': { maxBatchSize: 1, maxBatchTimeout: 0, maxRetries: 1 },
                    },
                  }
                : {}),
            })),
          ],
        },
      }),
    ],
    resolve: {
      // The test worker bundles workspace packages from source (as wrangler.jsonc's alias block does for the API
      // Worker); without it `@ebda/shared` resolves to ./dist/index.js, which exists only after a build.
      alias: [
        {
          find: '@ebda/shared/observe',
          replacement: here('../../packages/shared/src/observe-kit.ts'),
        },
        {
          find: '@ebda/shared/wa-v1',
          replacement: here('../../packages/shared/src/foundation/contracts/wa-v1.ts'),
        },
        {
          find: '@ebda/shared/request-guard',
          replacement: here('../../packages/shared/src/foundation/request-guard.ts'),
        },
        {
          find: '@ebda/shared/search-franco',
          replacement: here('../../packages/shared/src/search/franco-query.ts'),
        },
        { find: '@ebda/shared', replacement: here('../../packages/shared/src/index.ts') },
        // the query layer, as wrangler.jsonc's alias block maps it (lib/ai/call-meter.ts takes its SQL from here)
        { find: '@ebda-src/repo', replacement: here('../../packages/repo/src/index.ts') },
        // the same swap as wrangler.jsonc's alias block: the SDK's DOM-free XML parser (a Worker has no DOMParser).
        // Exact match only: the stub itself imports @aws-sdk/xml-builder/dist-es/* subpaths.
        { find: /^@aws-sdk\/xml-builder$/, replacement: here('./src/cf/stubs/aws-xml-builder.ts') },
      ],
    },
    test: {
      globalSetup: [
        '../../tests/global-setup-assistant-assets.ts',
        './workers-test/fixtures/outbound-end-check.ts',
      ],
      include: ['workers-test/**/*.test.ts'],
      setupFiles: ['./workers-test/outbound-setup.ts'],
      testTimeout: 60_000,
      hookTimeout: 60_000,
    },
  };
});
