#!/usr/bin/env node
// Ruling DEMO-REGEN-1: publish the committed demo media to the public media bucket, content-hashed and ADD-ONLY.
// Runs ONLY from .github/workflows/cf-demo-assets-publish.yml (production environment, the deploy credential); nobody runs it by hand.
//
// What it can write: objects `demo/<qamar|souq|jasmine|lamma|dahab>/<stem>.<hash8>.<webp|mp4>` in bucket `ebda-media`, with
// Content-Type and `Cache-Control: public, max-age=31536000, immutable`. It never deletes and never overwrites: a key that
// already exists IN R2 (checked against R2, never the public host, which caches a 404 for 4 h) with the same sha256 is skipped,
// a key that exists with other bytes aborts the run. Public URLs are verified with a cache-busting query and a body sha256. Every key is asserted against KEY_RE before any write. No other prefix is writable.
//
//   node scripts/storedemo/publish-demo-assets.mjs            dry run: prints the plan (new / present)
//   node scripts/storedemo/publish-demo-assets.mjs --apply    uploads what is missing, then verifies EVERY url (200, type, bytes)
//   needs CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID with --apply (wrangler reads them)
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEMO_STORES,
  REPO_SCRIPTS,
  loadManifest,
  buildManifest,
  serialise,
} from './demo-assets-manifest.mjs';

/** The repo's pinned wrangler (root devDependency). Never `npx`: that can download an unpinned latest from the network with the token in env. */
export const WRANGLER_BIN = path.resolve(REPO_SCRIPTS, '..', 'node_modules', '.bin', 'wrangler');
export function wranglerBin(exists = existsSync) {
  if (!exists(WRANGLER_BIN))
    throw new Error(
      `pinned wrangler not found at ${WRANGLER_BIN}: run npm ci --ignore-scripts first (this script never uses npx)`
    );
  return WRANGLER_BIN;
}

export const BUCKET = 'ebda-media';
export const PUBLIC_BASE = 'https://media.ebda.app';
export const CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const KEY_RE = new RegExp(
  `^demo/(${DEMO_STORES.join('|')})/[a-z0-9-]+\\.[0-9a-f]{8}\\.(webp|mp4)$`
);
const TYPES = { '.webp': 'image/webp', '.mp4': 'video/mp4' };

/** [{ store, name, key, file, bytes, type }] for the manifest. Throws on a key outside the allowed shape. */
export function planPublish(manifest, scriptsDir = REPO_SCRIPTS) {
  return Object.entries(manifest.assets).map(([logical, a]) => {
    const [store, name] = logical.split('/');
    const key = `demo/${store}/${a.file}`;
    if (!KEY_RE.test(key))
      throw new Error(`refused: ${key} is not a demo/<store>/<name>.<hash8>.<ext> key`);
    const file = path.join(scriptsDir, `${store}-demo`, 'assets', name);
    return {
      store,
      name,
      key,
      file,
      sha256: sha256(readFileSync(file)),
      bytes: a.bytes,
      type: TYPES[path.extname(a.file)],
    };
  });
}

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

/**
 * 'present' | 'missing', judged against R2 ITSELF (never the public host: media.ebda.app caches a 404 for 4 hours, so a
 * probe of a key before its upload would poison the verify after it). A present object whose body hash differs from the
 * local file aborts the run (never overwritten). `get(key)` returns the object bytes or null when the key does not exist.
 */
export async function remoteState(entry, get = wranglerGet) {
  const body = await get(entry.key);
  if (body === null) return 'missing';
  if (sha256(body) !== entry.sha256)
    throw new Error(
      `${entry.key}: already in R2 with different content (sha256 mismatch), never overwritten`
    );
  return 'present';
}

/** The public URL with a cache-busting query, so a cached 404 from before the upload cannot be served. */
export const bustUrl = (entry, nonce = Date.now()) =>
  `${PUBLIC_BASE}/${entry.key}?v=${entry.sha256.slice(0, 12)}-${nonce}`;

/** Fetch the URL as a shopper would: 200, an image/video type, and the sha256 of the BODY equal to the local file's. */
export async function verifyOne(entry, fetchImpl = fetch) {
  const res = await fetchImpl(bustUrl(entry));
  if (res.status !== 200) throw new Error(`verify ${entry.key}: HTTP ${res.status}`);
  const type = res.headers.get('content-type') ?? '';
  if (!type.startsWith(entry.type))
    throw new Error(`verify ${entry.key}: content-type ${type}, expected ${entry.type}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length !== entry.bytes || sha256(buf) !== entry.sha256)
    throw new Error(
      `verify ${entry.key}: body differs from the committed file (${buf.length} bytes, sha256 ${sha256(buf).slice(0, 12)})`
    );
}

/** Read one object from R2 through wrangler (`--remote`): bytes, or null when the key does not exist; any other failure throws. */
export function wranglerGet(key, run = spawnSync, bin = wranglerBin) {
  if (!KEY_RE.test(key)) throw new Error(`refused: ${key}`);
  const dir = mkdtempSync(path.join(tmpdir(), 'r2get-'));
  const out = path.join(dir, 'obj');
  try {
    const r = run(bin(), ['r2', 'object', 'get', `${BUCKET}/${key}`, '--file', out, '--remote'], {
      encoding: 'utf8',
      timeout: 120_000,
      env: process.env,
    });
    if (r.status === 0) return readFileSync(out);
    const err = `${r.stderr ?? ''}${r.stdout ?? ''}`;
    if (/specified key does not exist|NoSuchKey|10007/i.test(err)) return null;
    throw new Error(`get ${key} failed: ${err.slice(-300) || `exit ${r.status}`}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function wranglerPut(entry, run = spawnSync, bin = wranglerBin) {
  if (!KEY_RE.test(entry.key)) throw new Error(`refused: ${entry.key}`);
  const r = run(
    bin(),
    [
      'r2',
      'object',
      'put',
      `${BUCKET}/${entry.key}`,
      '--file',
      entry.file,
      '--content-type',
      entry.type,
      '--cache-control',
      CACHE_CONTROL,
      '--remote',
    ],
    { encoding: 'utf8', timeout: 120_000, env: process.env }
  );
  if (r.status !== 0)
    throw new Error(
      `put ${entry.key} failed: ${(r.stderr ?? '').toString().slice(-300) || `exit ${r.status}`}`
    );
}

export async function publish(
  manifest,
  {
    apply,
    get = wranglerGet,
    fetchImpl = fetch,
    put = wranglerPut,
    scriptsDir = REPO_SCRIPTS,
    log = console.log,
  } = {}
) {
  const plan = planPublish(manifest, scriptsDir);
  for (const e of plan)
    if (statSync(e.file).size !== e.bytes)
      throw new Error(`${e.file}: size differs from the manifest (run --write)`);
  const states = [];
  for (const e of plan) states.push([e, await remoteState(e, get)]);
  const missing = states.filter(([, s]) => s === 'missing').map(([e]) => e);
  log(
    `${apply ? 'APPLY' : 'DRY RUN'}: ${plan.length} demo assets, ${plan.length - missing.length} already published, ${missing.length} to upload`
  );
  for (const e of missing)
    log(`  ${apply ? 'put' : 'would put'} ${e.key} (${e.bytes} bytes, ${e.type})`);
  if (!apply) return { uploaded: 0, verified: 0, planned: missing.length };
  for (const e of missing) put(e);
  for (const e of plan) await verifyOne(e, fetchImpl);
  log(`verified ${plan.length} urls: 200, content-type, exact bytes`);
  return { uploaded: missing.length, verified: plan.length, planned: missing.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apply = process.argv.includes('--apply');
  const manifest = loadManifest();
  if (serialise(buildManifest()) !== serialise(manifest))
    throw new Error('demo-assets.manifest.json is stale: run demo-assets-manifest.mjs --write');
  if (apply && !(process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID))
    throw new Error('--apply needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID');
  publish(manifest, { apply }).catch(e => {
    console.error(`::error::${e.message}`);
    process.exit(1);
  });
}
