#!/usr/bin/env node
/**
 * The local stack of the first-shop journey: the four BUILT Workers (accounts, api, admin, web: tests/first-shop-e2e/build.sh) in
 * Miniflare (workerd, D1, Durable Objects, R2, KV, Queues, Workflows), bound to each other as in production, from their own wrangler configs.
 * web has an instance of its own: one Miniflare keeps ONE static-files folder for all its Workers, so web would be served admin's.
 *
 * Nothing here can reach the internet or production:
 *   - the browser resolves EVERY host name to the https front below (playwright.first-shop.config.ts);
 *   - every outbound fetch of every Worker goes through `dispatch`, which knows the local hosts only and refuses and records the rest;
 *   - each run has a random build id, and the spec reads it back through api.ebda.app before it types anything.
 *
 * What differs from production: no Vectorize and no Workers AI (both are remote only; the receipt reader gets one fixed answer), the last hop of mail (the EMAIL binding) and the
 * file store (S3 API) are kept in memory here, and every secret is a throwaway of this run.
 *
 * Test-only control, on its own plain http port: GET /mails, GET /refused, GET /build, POST /sql {db, sql, params}.
 */
import { createServer as createHttps } from 'node:https';
import { createServer as createHttp } from 'node:http';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Miniflare 5 takes a new options shape; the stack is written in the v4 shape wrangler's unstable_getMiniflareWorkerOptions still
// returns, so every instance goes through Miniflare's own converter.
import {
  Miniflare,
  convertV4MiniflareOptions,
  Request as MfRequest,
  Response as MfResponse,
} from 'miniflare';
import { unstable_getMiniflareWorkerOptions as workerOptionsOf } from 'wrangler';
import shared from '@ebda/shared';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, '.first-shop');
const FRONT_PORT = Number(process.env.FIRST_SHOP_PORT || 4943);
const CONTROL_PORT = Number(process.env.FIRST_SHOP_CONTROL_PORT || 4944);
const BUILD_ID = `first-shop-${randomUUID()}`;
const S3 = 's3.first-shop.test';

const mails = [];
const refused = [];
const files = new Map();
const tmp = mkdtempSync(path.join(tmpdir(), 'first-shop-'));
let mf; // accounts, api, admin
let mfWeb;

const es256 = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = {
  ...es256.privateKey.export({ format: 'jwk' }),
  kid: 'first-shop',
  alg: 'ES256',
  use: 'sig',
};
const secret = () => randomBytes(32).toString('hex');
const revalidate = secret();

const VARS = {
  accounts: {
    JWT_PRIVATE_JWK: JSON.stringify(jwk),
    MFA_KEY: randomBytes(32).toString('base64'),
    CLIENT_SECRET_PEPPER: randomBytes(32).toString('base64'),
  },
  api: {
    JWT_SECRET: secret(),
    ENCRYPTION_KEY: secret(),
    SUITE_BUYER_KEY_SECRET: secret(),
    ORDER_STATUS_LINK_SECRET: secret(),
    ALERTS_WEBHOOK_TOKEN: secret(),
    STORE_DO_SEED_TOKEN: secret(),
    REVALIDATE_SECRET: revalidate,
    TAP_API_KEY: 'k',
    TAP_SECRET_KEY: 's',
    TAP_WEBHOOK_SECRET: secret(),
    STORAGE_ENDPOINT: `https://${S3}`,
    STORAGE_ACCESS_KEY: 'k',
    STORAGE_SECRET_KEY: 's',
    STORAGE_BUCKET: 'media',
    STORAGE_PRIVATE_BUCKET: 'private',
    STORAGE_PUBLIC_URL: 'https://media.ebda.app',
    EBDA_STORE_ZONE_ENABLED: 'true',
    EBDA_INSTAPAY_HANDLE: 'first-shop@instapay',
    // no AI binding here, so say so: the boot check refuses semantic search without a provider
    SEARCH_SEMANTIC_ENABLED: 'false',
  },
  admin: { EBDA_STORE_ZONE_ENABLED: 'true' },
  // the zone stays on: build.sh bakes it into the pages, and the journey's shop lives on myebda.com
  web: { ...webDeployVars(), REVALIDATE_SECRET: revalidate, EBDA_STORE_ZONE_ENABLED: 'true' },
};

/**
 * The `--var` settings of cf-web-deploy.yml, read from that file: the repo variable where the workflow hands it over, else the deploy's
 * own default. A setting in another form, or a repo variable that first-shop-journey.yml does not pass, stops the stack.
 */
function webDeployVars() {
  const deploy = readFileSync(path.join(ROOT, '.github/workflows/cf-web-deploy.yml'), 'utf8');
  const own = ['BUILD_COMMIT_SHA', 'SENTRY_DSN']; // per build, and a secret: set elsewhere or left out
  const names = [...deploy.matchAll(/--var "(\w+):/g)].map(m => m[1]).filter(n => !own.includes(n));
  const vars = {};
  for (const [, name, repoVar, fallback] of deploy.matchAll(
    /--var "(\w+):\$\{\{ vars\.(\w+) \|\| '([^']*)' \}\}"/g
  )) {
    if (process.env.CI && process.env[repoVar] === undefined)
      throw new Error(`first-shop-journey.yml must pass vars.${repoVar}`);
    vars[name] = process.env[repoVar] || fallback;
  }
  const unread = names.filter(n => !(n in vars));
  if (names.length === 0 || unread.length > 0)
    throw new Error(`cannot read the --var settings of cf-web-deploy.yml: ${unread.join(', ')}`);
  return vars;
}

const workerFor = host => {
  if (host === 'accounts.ebda.app') return 'ebda-accounts';
  if (host === 'api.ebda.app') return 'ebda-api';
  if (host === 'store.ebda.app') return 'ebda-admin';
  if (/^[a-z0-9-]+\.(ebda\.app|myebda\.com)$/.test(host)) return 'ebda-web';
  return null;
};

async function fileStore(request, url) {
  const key = url.hostname === S3 ? url.pathname.slice(1) : `media${url.pathname}`;
  if (request.method === 'PUT') {
    files.set(key, {
      body: Buffer.from(await request.arrayBuffer()),
      type: request.headers.get('content-type') || 'application/octet-stream',
    });
    return new MfResponse('', { headers: { etag: `"${files.size}"` } });
  }
  if (request.method === 'DELETE') files.delete(key);
  const hit = files.get(key);
  if (!hit) return new MfResponse('', { status: request.method === 'DELETE' ? 204 : 404 });
  return new MfResponse(request.method === 'HEAD' ? null : hit.body, {
    headers: { 'content-type': hit.type, 'access-control-allow-origin': '*' },
  });
}

/**
 * Hands a request to the Worker named in the header, through a service binding: `mf.getWorker(name).fetch` would go straight to the
 * Worker's script and skip Cloudflare's own asset router (static files, `_headers`), which answers first in production.
 */
const edgeFor = apps => ({
  name: 'edge',
  modules: true,
  compatibilityDate: '2026-08-01',
  // Miniflare itself answers 403 to a request whose Origin is not a declared route (its guard for developer machines)
  routes: ['*.ebda.app/*', '*.myebda.com/*'],
  serviceBindings: Object.fromEntries(apps.map(app => [`ebda-${app}`, `ebda-${app}`])),
  script: `export default {
    fetch(request, env) {
      const headers = new Headers(request.headers);
      const name = headers.get('x-first-shop-worker');
      headers.delete('x-first-shop-worker');
      headers.set('host', new URL(request.url).host); // always there in production; a Node request cannot set it
      return env[name].fetch(new Request(request, { headers, redirect: 'manual' }));
    },
  };`,
});

async function toWorker(name, request) {
  const headers = new Headers(request.headers);
  headers.set('x-first-shop-worker', name);
  const edge = await (name === 'ebda-web' ? mfWeb : mf).getWorker('edge');
  return edge.fetch(new MfRequest(request, { headers, redirect: 'manual' }));
}

/** The only "internet" of this stack. */
async function dispatch(request) {
  const url = new URL(request.url);
  if (url.hostname === S3 || url.hostname === 'media.ebda.app') return fileStore(request, url);
  const name = workerFor(url.hostname);
  if (!name) {
    refused.push({ method: request.method, url: url.origin + url.pathname });
    return new MfResponse('not part of the local stack', { status: 503 });
  }
  return toWorker(name, request);
}

const MODULE_TYPES = {
  '.wasm': 'CompiledWasm',
  '.bin': 'Data',
  '.txt': 'Text',
  '.html': 'Text',
  '.cjs': 'CommonJS',
  '.mjs': 'ESModule',
  '.js': 'ESModule',
};
function modulesOf(dir) {
  const all = readdirSync(dir, { recursive: true }).map(String);
  const main = all.filter(
    f => f.endsWith('.js') && !f.includes('/') && existsSync(path.join(dir, `${f}.map`))
  );
  if (main.length !== 1)
    throw new Error(
      `${dir}: expected one bundled entry, found ${main.join(', ') || 'none'}; run build.sh`
    );
  const rest = all.filter(f => f !== main[0] && MODULE_TYPES[path.extname(f)]);
  return [main[0], ...rest].map(f => ({
    type: MODULE_TYPES[path.extname(f)],
    path: path.join(dir, f),
  }));
}

function worker(app) {
  const { workerOptions } = workerOptionsOf(path.join(OUT, `${app}.wrangler.jsonc`));
  const o = { ...workerOptions, name: `ebda-${app}`, rootPath: undefined };
  for (const remoteOnly of ['ai', 'vectorize', 'images', 'email']) delete o[remoteOnly];
  o.modulesRoot = path.join(OUT, app);
  o.modules = modulesOf(o.modulesRoot);
  o.bindings = { ...o.bindings, ...VARS[app], BUILD_COMMIT_SHA: BUILD_ID };
  o.outboundService = dispatch;
  // One Miniflare keeps ONE static-files folder for all its Workers (see the head of this file), and that folder is admin's: accounts'
  // own `assets` block (its Plex fonts, served on the real host) is left out here, as before it had one.
  if (app === 'accounts') delete o.assets;
  else if (o.assets) o.assets = { ...o.assets, directory: path.join(OUT, `${app}-assets`) };
  if (app === 'api') {
    // The sign-up form-timestamp gate (default 3000 ms, abuse-config.ts) refuses a sign-up posted too soon after the form loaded:
    // a fast CI runner trips it and the journey flakes (register row 3676). The unit and integration configs set it to 0 too.
    o.bindings = { ...o.bindings, SIGNUP_MIN_FILL_MS: '0' };
    o.serviceBindings = {
      ...o.serviceBindings,
      EMAIL: { name: 'mailbox', entrypoint: 'Mailbox' },
      STOREFRONT: request => toWorker('ebda-web', request),
    };
    // Miniflare 5 has no wrappedBindings: AI is an RPC binding to the stand-in's entrypoint, so `env.AI.run(model, input)` still works.
    o.serviceBindings.AI = { name: 'receipt-reader', entrypoint: 'ReceiptReader' };
    // The receipt reader passes `{ signal }` to `env.AI.run`; over RPC that needs AbortSignal serialization on both
    // sides. Local stack only: production's AI binding is not RPC, so the deployed api keeps its own flags.
    o.compatibilityFlags = [
      ...new Set([...(o.compatibilityFlags ?? []), 'enable_abortsignal_rpc']),
    ];
  }
  return o;
}

/**
 * In place of Workers AI: ONE fixed answer, only to a question that carries a picture (the InstaPay receipt reader). Every other question
 * fails, as it does without the binding, so no step can lean on a made-up model answer.
 */
const receiptReader = () => ({
  name: 'receipt-reader',
  modules: true,
  bindings: {
    ANSWER: JSON.stringify({
      ...JSON.parse(readFileSync(path.join(ROOT, 'tests/first-shop-e2e/receipt.json'), 'utf8')),
      date: new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }), // today, YYYY-MM-DD
    }),
  },
  compatibilityDate: '2026-08-01',
  compatibilityFlags: ['enable_abortsignal_rpc'], // receives the api's `{ signal }` (see worker())
  script: `import { WorkerEntrypoint } from 'cloudflare:workers';
    export class ReceiptReader extends WorkerEntrypoint {
      async run(model, input) {
        const asked = JSON.stringify(input?.messages ?? '');
        if (!asked.includes('data:image/png;base64,')) throw new Error('no AI in the local stack');
        return { response: this.env.ANSWER };
      }
    }
    export default { fetch: () => new Response(null, { status: 404 }) };`,
});

async function applyMigrations(workerName, binding, dir) {
  const db = await mf.getD1Database(binding, workerName);
  const { unstable_splitSqlQuery } = await import('wrangler');
  for (const f of readdirSync(dir)
    .filter(n => n.endsWith('.sql'))
    .sort())
    for (const q of unstable_splitSqlQuery(readFileSync(path.join(dir, f), 'utf8')))
      await db.prepare(q).run();
  return db;
}

/** Platform data that production already has before any merchant arrives: the cutover markers and the plans. */
async function seedPlatform(db) {
  for (const k of ['platform', 'access', 'billing'])
    await db
      .prepare(
        `INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, '{"on":true}')`
      )
      .bind(`first-shop-${k}`, `platform_cutover.${k}`)
      .run();
  for (const p of shared.DEFAULT_PLAN_SEEDS)
    await db
      .prepare(
        'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor) VALUES (?1,?2,?3,?4,?5,?6,49900,499000)'
      )
      .bind(`plan-${p.code}`, p.code, p.nameEn, p.nameAr, p.featureTier, JSON.stringify(p.limits))
      .run();
}

const readBody = async req => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
};

/** The https front the browser talks to: what Cloudflare's edge is in production (host routing + the client address). */
async function front(req, res) {
  try {
    const host = String(req.headers.host).split(':')[0];
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers))
      if (!['connection', 'host', 'transfer-encoding', 'accept-encoding'].includes(k))
        headers.set(k, String(v));
    // the merchant and the shopper sit on different networks, as in real life
    headers.set(
      'cf-connecting-ip',
      /first-shop-shopper/.test(req.headers['user-agent'] ?? '') ? '203.0.113.20' : '203.0.113.10'
    );
    headers.set('x-forwarded-proto', 'https');
    const r = await dispatch(
      new MfRequest(`https://${host}${req.url}`, {
        method: req.method,
        headers,
        body,
        redirect: 'manual',
      })
    );
    const out = {};
    for (const [k, v] of r.headers)
      if (!['content-encoding', 'content-length', 'transfer-encoding', 'set-cookie'].includes(k))
        out[k] = v;
    const cookies = r.headers.getSetCookie();
    if (cookies.length) out['set-cookie'] = cookies;
    res.writeHead(r.status, out);
    if (r.body) for await (const c of r.body) res.write(c);
    res.end();
  } catch (err) {
    console.error('[front]', req.method, req.headers.host, req.url.split('?')[0], err);
    if (!res.headersSent) res.writeHead(502);
    res.end();
  }
}

async function control(req, res) {
  const json = v =>
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
  try {
    if (req.url === '/mails') return json(mails);
    if (req.url === '/refused') return json(refused);
    if (req.url === '/build') return json(BUILD_ID);
    if (req.url === '/sql' && req.method === 'POST') {
      const { db, sql, params = [] } = JSON.parse(String(await readBody(req)));
      const d1 =
        db === 'accounts'
          ? await mf.getD1Database('DB', 'ebda-accounts')
          : await mf.getD1Database('PLATFORM_DB', 'ebda-api');
      return json(
        await d1
          .prepare(sql)
          .bind(...params)
          .all()
      );
    }
    res.writeHead(404).end();
  } catch (err) {
    res.writeHead(500).end(String(err));
  }
}

async function main() {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      host: '127.0.0.1',
      port: 0,
      workers: [
        {
          name: 'mailbox',
          modules: true,
          compatibilityDate: '2026-08-01',
          serviceBindings: {
            KEEP: async request => {
              mails.push({ at: Date.now(), ...(await request.json()) });
              return new MfResponse('ok');
            },
          },
          script: `import { WorkerEntrypoint } from 'cloudflare:workers';
          export class Mailbox extends WorkerEntrypoint {
            async send(message) {
              await this.env.KEEP.fetch('https://mailbox.test/', { method: 'POST', body: JSON.stringify(message) });
              return { messageId: crypto.randomUUID() };
            }
          }
          export default { fetch: () => new Response(null, { status: 404 }) };`,
        },
        receiptReader(),
        edgeFor(['accounts', 'api', 'admin']),
        ...['accounts', 'api', 'admin'].map(worker),
      ],
    })
  );
  mfWeb = new Miniflare(
    convertV4MiniflareOptions({
      host: '127.0.0.1',
      port: 0,
      workers: [edgeFor(['web']), worker('web')],
    })
  );
  await Promise.all([mf.ready, mfWeb.ready]);
  await applyMigrations('ebda-accounts', 'DB', path.join(ROOT, 'apps/accounts/migrations'));
  await seedPlatform(
    await applyMigrations(
      'ebda-api',
      'PLATFORM_DB',
      path.join(ROOT, 'packages/cf-schema/migrations/platform')
    )
  );

  // a throwaway certificate: the browser context ignores its issuer, the cookies still need https
  const [key, cert] = [path.join(tmp, 'k.pem'), path.join(tmp, 'c.pem')];
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '2',
      '-subj',
      '/CN=first-shop.test',
    ],
    { stdio: 'ignore' }
  );
  createHttps({ key: readFileSync(key), cert: readFileSync(cert) }, front).listen(
    FRONT_PORT,
    '127.0.0.1'
  );
  createHttp(control).listen(CONTROL_PORT, '127.0.0.1', () =>
    console.log(`first-shop stack ready (${BUILD_ID})`)
  );
}

const stop = async () => {
  await Promise.allSettled([mf?.dispose(), mfWeb?.dispose()]);
  rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
main().catch(async err => {
  console.error(err);
  rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
});
