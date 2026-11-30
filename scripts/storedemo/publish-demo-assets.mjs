#!/usr/bin/env node
// Ruling DEMO-REGEN-1: publish the committed demo media to the public media bucket, content-hashed and ADD-ONLY.
// Runs ONLY from .github/workflows/cf-demo-assets-publish.yml (production environment, the deploy credential); nobody runs it by hand.
//
// What it can write: objects `demo/<qamar|souq|jasmine|lamma|dahab>/<stem>.<hash8>.<webp|mp4>` in bucket `ebda-media`, with
// Content-Type and `Cache-Control: public, max-age=31536000, immutable`. It never deletes and never overwrites: a key that
// already answers 200 on the public host with the same byte length is skipped (the name IS the content hash), a key that
// answers 200 with other bytes aborts the run. Every key is asserted against KEY_RE before any write. No other prefix is writable.
//
//   node scripts/storedemo/publish-demo-assets.mjs            dry run: prints the plan (new / present)
//   node scripts/storedemo/publish-demo-assets.mjs --apply    uploads what is missing, then verifies EVERY url (200, type, bytes)
//   needs CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID with --apply (wrangler reads them)
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEMO_STORES,
  REPO_SCRIPTS,
  loadManifest,
  buildManifest,
  serialise,
} from './demo-assets-manifest.mjs';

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
    return {
      store,
      name,
      key,
      file: path.join(scriptsDir, `${store}-demo`, 'assets', name),
      bytes: a.bytes,
      type: TYPES[path.extname(a.file)],
    };
  });
}

/** 'present' (200, same bytes) | 'missing' (404) | throws on any other answer or a byte mismatch. */
export async function remoteState(entry, fetchImpl = fetch) {
  const res = await fetchImpl(`${PUBLIC_BASE}/${entry.key}`, { method: 'HEAD' });
  if (res.status === 404) return 'missing';
  if (res.status !== 200) throw new Error(`${entry.key}: HEAD answered ${res.status}`);
  const len = Number(res.headers.get('content-length'));
  if (len !== entry.bytes)
    throw new Error(
      `${entry.key}: already published with ${len} bytes, expected ${entry.bytes} (never overwritten)`
    );
  return 'present';
}

/** Fetch the URL as a shopper would: 200, an image/video type, the exact byte length. */
export async function verifyOne(entry, fetchImpl = fetch) {
  const res = await fetchImpl(`${PUBLIC_BASE}/${entry.key}`);
  if (res.status !== 200) throw new Error(`verify ${entry.key}: HTTP ${res.status}`);
  const type = res.headers.get('content-type') ?? '';
  if (!type.startsWith(entry.type))
    throw new Error(`verify ${entry.key}: content-type ${type}, expected ${entry.type}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length !== entry.bytes)
    throw new Error(`verify ${entry.key}: ${buf.length} bytes, expected ${entry.bytes}`);
}

export function wranglerPut(entry, run = spawnSync) {
  if (!KEY_RE.test(entry.key)) throw new Error(`refused: ${entry.key}`);
  const r = run(
    'npx',
    [
      'wrangler',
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
  { apply, fetchImpl = fetch, put = wranglerPut, scriptsDir = REPO_SCRIPTS, log = console.log } = {}
) {
  const plan = planPublish(manifest, scriptsDir);
  for (const e of plan)
    if (statSync(e.file).size !== e.bytes)
      throw new Error(`${e.file}: size differs from the manifest (run --write)`);
  const states = [];
  for (const e of plan) states.push([e, await remoteState(e, fetchImpl)]);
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
